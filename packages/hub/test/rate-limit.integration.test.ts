import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

function addressOf(hub: Awaited<ReturnType<typeof createHub>>): string {
  const address = hub.server.server.address();
  if (!address || typeof address === "string") throw new Error("Hub did not bind a TCP port");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function login(base: string): Promise<string> {
  const id = randomUUID();
  const email = `rl-${id}@example.com`;
  const totpSecret = makeTotpSecret();
  await pool!.query(
    `INSERT INTO operators (id, email, password_hash, totp_secret_enc, role)
     VALUES ($1, $2, $3, $4, 'operator')`,
    [id, email, await hashPassword("RLPass1!"), await encryptTotpSecret(totpSecret)],
  );
  const response = await fetch(`${base}/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "RLPass1!", code: generateSync({ secret: totpSecret }) }),
  });
  const headers = response.headers as { getSetCookie?: () => string[] };
  return (headers.getSetCookie?.() ?? [])
    .filter((cookie) => cookie.startsWith("__Host-ah_session=") || cookie.startsWith("__Host-ah_session.sig="))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

describeWithDatabase("REST rate limit", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";
  let cookies = "";

  beforeAll(async () => {
    if (!pool || !config) throw new Error("TEST_DATABASE_URL is required");
    hub = createHub(config);
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);
    cookies = await login(base);
  });

  afterAll(async () => {
    await hub?.stop();
    if (pool) await pool.end();
  });

  it("allows 60 requests per minute then answers 429", async () => {
    if (!pool) throw new Error("TEST_DATABASE_URL is required");
    let limited = false;
    let allowed = 0;
    for (let i = 0; i < 70; i += 1) {
      const response = await fetch(`${base}/v1/me`, { headers: { Cookie: cookies } });
      if (response.status === 429) { limited = true; break; }
      if (response.ok) allowed += 1;
    }
    expect(limited).toBe(true);
    expect(allowed).toBeGreaterThanOrEqual(60);
  });
});
