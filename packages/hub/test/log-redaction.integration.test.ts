import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { Pool } from "pg";
import { generateSync } from "otplib";
import type { AddressInfo } from "node:net";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import { encryptTotpSecret, hashPassword, makeTotpSecret } from "../src/auth.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;
const config = databaseUrl ? parseConfig({
  NODE_ENV: "test",
  HUB_HOST: "localhost",
  PORT: "0",
  METRICS_PORT: "0",
  DATABASE_URL: databaseUrl,
  SESSION_SECRET: "test-session-secret-32-bytes-long!!",
  TOTP_ENC_KEY: "test-totp-encryption-key-32-bytes!!",
  INTERNAL_TOKEN: "test-internal-token",
  LIVEKIT_API_KEY: "test-livekit-key",
  LIVEKIT_API_SECRET: "test-livekit-secret",
}) : undefined;
const describeWithDatabase = describe.skipIf(!databaseUrl || !pool || !config);

// NFR-07: logs must not contain tokens, passwords, or API keys.
describeWithDatabase("log redaction", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";
  let cookies = "";
  const lines: string[] = [];
  const stream = new PassThrough();
  const password = "RedactTestPass1!";

  beforeAll(async () => {
    if (!pool || !config) throw new Error("TEST_DATABASE_URL is required");
    stream.on("data", (chunk) => {
      for (const line of String(chunk).split("\n")) {
        if (line.trim()) lines.push(line);
      }
    });
    hub = createHub(config, { logStream: stream });
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);

    const id = randomUuid();
    const email = `redact-${id}@example.com`;
    const totpSecret = makeTotpSecret();
    await pool.query(
      `INSERT INTO operators (id, email, password_hash, totp_secret_enc, role)
       VALUES ($1, $2, $3, $4, 'operator')`,
      [id, email, await hashPassword(password), await encryptTotpSecret(totpSecret)],
    );
    const response = await fetch(`${base}/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, code: generateSync({ secret: totpSecret }) }),
    });
    const headers = response.headers as { getSetCookie?: () => string[] };
    cookies = (headers.getSetCookie?.() ?? [])
      .filter((cookie) => cookie.startsWith("__Host-ah_session=") || cookie.startsWith("__Host-ah_session.sig="))
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
    lines.length = 0;
  });

  afterAll(async () => {
    await hub?.stop();
    stream.destroy();
    if (pool) await pool.end();
  });

  it("redacts passwords and cookies from log output", async () => {
    if (!pool) throw new Error("TEST_DATABASE_URL is required");

    await fetch(`${base}/v1/me`, { headers: { Cookie: cookies } });
    await flushLogs();

    const output = lines.join("\n");
    // The raw password must never appear in logs.
    expect(output).not.toContain(password);
    // The raw session cookie value must never appear in logs.
    const cookieValue = cookies.split(";").find((c) => c.startsWith("__Host-ah_session="))?.split("=")[1];
    if (cookieValue) expect(output).not.toContain(cookieValue);
    // The raw authorization token must never appear in logs.
    expect(output).not.toContain("secret-token-value-12345");
    // No token, password, or API key may appear in the scanned log output (NFR-07).
    expect(output).not.toContain("test-internal-token");
    expect(output).not.toContain("test-session-secret-32-bytes-long!!");
    expect(output).not.toContain("test-totp-encryption-key-32-bytes!!");
  });

  it("redacts an Authorization header", async () => {
    if (!pool) throw new Error("TEST_DATABASE_URL is required");
    lines.length = 0;
    await fetch(`${base}/v1/me`, {
      headers: { Cookie: cookies, Authorization: "Bearer secret-token-value-12345" },
    });
    await flushLogs();
    const output = lines.join("\n");
    expect(output).not.toContain("secret-token-value-12345");
    expect(output).not.toContain("test-internal-token");
    expect(output).not.toContain(password);
    const cookieValue = cookies.split(";").find((c) => c.startsWith("__Host-ah_session="))?.split("=")[1];
    if (cookieValue) expect(output).not.toContain(cookieValue);
  });
});

function addressOf(hub: Awaited<ReturnType<typeof createHub>>): string {
  const address = hub.server.server.address();
  if (!address || typeof address === "string") throw new Error("Hub did not bind a TCP port");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

function flushLogs(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100));
}

function randomUuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
