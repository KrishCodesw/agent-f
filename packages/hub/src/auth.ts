import argon2 from "argon2";
import { generateURI, generateSecret, verifySync } from "otplib";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
} from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

const TOTP_ISSUER = "Agent Hub";

// ---------------------------------------------------------------------------
// Password hashing (12.2 step 1): Argon2id, 64 MiB, 3 passes, 1 lane
// ---------------------------------------------------------------------------

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 64 * 1024, // 64 MiB
    timeCost: 3,
    parallelism: 1,
    hashLength: 32,
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}

// ---------------------------------------------------------------------------
// TOTP (12.2 step 2): secret encrypted with AES-256-GCM, key from TOTP_ENC_KEY
// ---------------------------------------------------------------------------

export function makeTotpSecret(): string {
  return generateSecret();
}

export function totpSetupUri(email: string, secret: string): string {
  return generateURI({ issuer: TOTP_ISSUER, label: email, secret });
}

export function verifyTotp(token: string, secret: string): boolean {
  return verifySync({ token, secret }).valid === true;
}

function encKeyBuffer(): Promise<Buffer> {
  const key = process.env.TOTP_ENC_KEY;
  if (!key) throw new Error("TOTP_ENC_KEY is not set");
  return scryptAsync(key, "agent-hub-totp", 32) as Promise<Buffer>;
}

export async function encryptTotpSecret(secret: string): Promise<Buffer> {
  const key = await encKeyBuffer();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(secret, "utf8")), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

export async function decryptTotpSecret(encrypted: Buffer): Promise<string> {
  const key = await encKeyBuffer();
  const iv = encrypted.subarray(0, 12);
  const tag = encrypted.subarray(12, 28);
  const body = encrypted.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(body), decipher.final()]);
  return decrypted.toString("utf8");
}

// ---------------------------------------------------------------------------
// Sessions (12.2 step 3): random 256-bit id, hash stored, signed cookie
// ---------------------------------------------------------------------------

export function makeSessionId(): string {
  return randomBytes(32).toString("hex");
}

export function hashSessionId(sessionId: string): Buffer {
  return createHash("sha256").update(sessionId).digest();
}

export const SESSION_COOKIE = "__Host-ah_session";
export const SESSION_IDLE_MS = 30 * 60 * 1000; // 30 minutes
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000; // 12 hours

export interface SessionRecord {
  operatorId: string;
  csrfToken: string;
  createdAt: number;
  lastActivityAt: number;
}

export class SessionStore {
  private sessions = new Map<Buffer, SessionRecord>();

  create(sessionId: string, operatorId: string, csrfToken: string): SessionRecord {
    const hash = hashSessionId(sessionId);
    const now = Date.now();
    const record: SessionRecord = { operatorId, csrfToken, createdAt: now, lastActivityAt: now };
    this.sessions.set(hash, record);
    return record;
  }

  get(sessionId: string): SessionRecord | undefined {
    return this.sessions.get(hashSessionId(sessionId));
  }

  touch(sessionId: string): void {
    const record = this.sessions.get(hashSessionId(sessionId));
    if (record) record.lastActivityAt = Date.now();
  }

  delete(sessionId: string): void {
    this.sessions.delete(hashSessionId(sessionId));
  }

  isExpired(record: SessionRecord, now: number = Date.now()): boolean {
    return (
      now - record.createdAt > SESSION_ABSOLUTE_MS ||
      now - record.lastActivityAt > SESSION_IDLE_MS
    );
  }
}

// ---------------------------------------------------------------------------
// CSRF token
// ---------------------------------------------------------------------------

export function makeCsrfToken(): string {
  return randomBytes(16).toString("hex");
}

// ---------------------------------------------------------------------------
// Lockout (12.2 step 1): 5 failures in 15 minutes
// ---------------------------------------------------------------------------

export const LOCKOUT_MAX_FAILURES = 5;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

interface FailureRecord {
  count: number;
  firstFailureAt: number;
}

export class LockoutStore {
  private failures = new Map<string, FailureRecord>();

  recordFailure(identifier: string): { count: number; locked: boolean } {
    const now = Date.now();
    let rec = this.failures.get(identifier);
    if (!rec || now - rec.firstFailureAt > LOCKOUT_WINDOW_MS) {
      rec = { count: 1, firstFailureAt: now };
      this.failures.set(identifier, rec);
      return { count: 1, locked: false };
    }
    rec.count += 1;
    return { count: rec.count, locked: rec.count >= LOCKOUT_MAX_FAILURES };
  }

  isLocked(identifier: string, now: number = Date.now()): boolean {
    const rec = this.failures.get(identifier);
    if (!rec) return false;
    if (now - rec.firstFailureAt > LOCKOUT_WINDOW_MS) return false;
    return rec.count >= LOCKOUT_MAX_FAILURES;
  }

  clear(identifier: string): void {
    this.failures.delete(identifier);
  }
}
