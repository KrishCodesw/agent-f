import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import type { AddressInfo } from "node:net";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";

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

const headers = (token: string) => ({
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json",
});

const alertBody = (overrides: Record<string, unknown> = {}) => ({
  alertname: "HubMetricsDown",
  severity: "critical",
  status: "firing" as const,
  summary: "The hub metrics endpoint does not answer.",
  startedAt: new Date().toISOString(),
  ...overrides,
});

describeWithDatabase("internal alerts", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";

  beforeAll(async () => {
    if (!pool || !config) throw new Error("TEST_DATABASE_URL is required");
    hub = createHub(config);
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);
  });

  afterAll(async () => {
    await hub?.stop();
    if (pool) await pool.end();
  });

  it("rejects alerts without a bearer token", async () => {
    const response = await fetch(`${base}/internal/alerts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(alertBody()),
    });
    expect(response.status).toBe(401);
  });

  it("writes alert.firing and alert.resolved audit rows", async () => {
    if (!pool) throw new Error("TEST_DATABASE_URL is required");

    const firing = await fetch(`${base}/internal/alerts`, {
      method: "POST",
      headers: headers("test-internal-token"),
      body: JSON.stringify(alertBody()),
    });
    expect(firing.status).toBe(200);

    const resolved = await fetch(`${base}/internal/alerts`, {
      method: "POST",
      headers: headers("test-internal-token"),
      body: JSON.stringify(alertBody({ status: "resolved", resolvedAt: new Date().toISOString() })),
    });
    expect(resolved.status).toBe(200);

    const rows = await pool.query(
      "SELECT action, actor_kind, detail FROM audit_log WHERE action LIKE 'alert.%' ORDER BY ts DESC LIMIT 2",
    );
    const actions = rows.rows.map((row) => row.action);
    expect(actions).toContain("alert.firing");
    expect(actions).toContain("alert.resolved");
    for (const row of rows.rows) {
      expect(row.actor_kind).toBe("system");
      expect((row.detail as Record<string, unknown>).alertname).toBe("HubMetricsDown");
    }
  });

  it("rejects an invalid alert body", async () => {
    if (!pool) throw new Error("TEST_DATABASE_URL is required");

    const before = await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'alert.%'");

    const response = await fetch(`${base}/internal/alerts`, {
      method: "POST",
      headers: headers("test-internal-token"),
      body: JSON.stringify({ alertname: "" }),
    });
    expect(response.status).toBe(400);

    const after = await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'alert.%'");
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});
