import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import type { AddressInfo } from "node:net";

const databaseUrl = process.env.TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;

const baseEnv = {
  NODE_ENV: "test",
  HUB_HOST: "localhost",
  PORT: "0",
  METRICS_PORT: "0",
  DATABASE_URL: databaseUrl ?? "postgres://invalid:invalid@127.0.0.1:1/invalid",
  SESSION_SECRET: "test-session-secret-32-bytes-long!!",
  TOTP_ENC_KEY: "test-totp-encryption-key-32-bytes!!",
  INTERNAL_TOKEN: "test-internal-token",
  LIVEKIT_API_KEY: "test-livekit-key",
  LIVEKIT_API_SECRET: "test-livekit-secret",
};

const localConfig = databaseUrl
  ? parseConfig({
      ...baseEnv,
      AUTH_MODE: "local",
      LOCAL_ADMIN_EMAIL: "local@agenthub.test",
      LOCAL_ADMIN_PASSWORD: "LocalTestPassword1!",
    })
  : undefined;

function baseUrl(hub: Awaited<ReturnType<typeof createHub>>): string {
  const address = hub.server.server.address();
  if (!address || typeof address === "string") throw new Error("Hub did not bind a TCP port");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

describe("local auth mode", () => {
  it("rejects local mode on a non-loopback host", () => {
    expect(() => parseConfig({
      ...baseEnv,
      HUB_HOST: "hub.example.com",
      AUTH_MODE: "local",
      LOCAL_ADMIN_EMAIL: "local@agenthub.test",
      LOCAL_ADMIN_PASSWORD: "LocalTestPassword1!",
    })).toThrow(/loopback/);
  });

  it("requires generated local admin credentials", () => {
    expect(() => parseConfig({ ...baseEnv, AUTH_MODE: "local" })).toThrow(/LOCAL_ADMIN/);
  });

  describe.skipIf(!databaseUrl || !pool || !localConfig)("real Postgres endpoints", () => {
    let hub: Awaited<ReturnType<typeof createHub>>;
    let base: string;

    beforeAll(async () => {
      if (!pool || !localConfig) throw new Error("TEST_DATABASE_URL is required");
      process.env.TOTP_ENC_KEY = localConfig.TOTP_ENC_KEY;
      process.env.SESSION_SECRET = localConfig.SESSION_SECRET;
      await pool.query("DELETE FROM operators WHERE email = $1", [localConfig.LOCAL_ADMIN_EMAIL]);
      hub = createHub(localConfig);
      await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
      base = baseUrl(hub);
    });

    afterAll(async () => {
      await hub?.stop();
      await pool?.query("DELETE FROM operators WHERE email = $1", [localConfig?.LOCAL_ADMIN_EMAIL ?? "local@agenthub.test"]);
    });

    it("creates the admin on start and reports local mode", async () => {
      const res = await fetch(`${base}/v1/auth/mode`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ authMode: "local", localEmail: "local@agenthub.test" });
      const operator = await pool?.query("SELECT role FROM operators WHERE email = $1", [localConfig?.LOCAL_ADMIN_EMAIL]);
      expect(operator?.rows[0]?.role).toBe("admin");
    });

    it("signs in with email and password only, without TOTP", async () => {
      const res = await fetch(`${base}/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "local@agenthub.test", password: "LocalTestPassword1!" }),
      });
      expect(res.status).toBe(200);
      const cookies = res.headers.getSetCookie();
      expect(cookies.some((cookie) => cookie.startsWith("ah_session="))).toBe(true);
      expect(cookies.some((cookie) => cookie.includes("Secure"))).toBe(false);
      const cookieHeader = cookies.map((cookie) => cookie.split(";")[0]).join("; ");
      const me = await fetch(`${base}/v1/me`, { headers: { Cookie: cookieHeader } });
      expect(me.status).toBe(200);
      const body = await me.json() as { operator: { email: string } };
      expect(body.operator.email).toBe("local@agenthub.test");
    });

    it("rejects a wrong password", async () => {
      const res = await fetch(`${base}/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "local@agenthub.test", password: "WrongPassword1!" }),
      });
      expect(res.status).toBe(401);
    });

    it("re-upserts the admin password on restart", async () => {
      const updated = parseConfig({
        ...baseEnv,
        AUTH_MODE: "local",
        LOCAL_ADMIN_EMAIL: "local@agenthub.test",
        LOCAL_ADMIN_PASSWORD: "RotatedLocalPassword2!",
      });
      const restarted = createHub(updated);
      await restarted.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
      try {
        const res = await fetch(`${baseUrl(restarted)}/v1/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "local@agenthub.test", password: "RotatedLocalPassword2!" }),
        });
        expect(res.status).toBe(200);
      } finally {
        await restarted.stop();
      }
    });
  });
});
