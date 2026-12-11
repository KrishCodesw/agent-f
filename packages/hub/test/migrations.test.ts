import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import type { AddressInfo } from "node:net";

const databaseUrl = process.env.TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;
const testConfig = databaseUrl
  ? parseConfig({
      NODE_ENV: "test",
      HUB_HOST: "localhost",
      PORT: "8080",
      METRICS_PORT: "9100",
      DATABASE_URL: databaseUrl,
      SESSION_SECRET: "test-session-secret",
      TOTP_ENC_KEY: "test-totp-encryption-key",
      INTERNAL_TOKEN: "test-internal-token",
      LIVEKIT_API_KEY: "test-livekit-key",
      LIVEKIT_API_SECRET: "test-livekit-secret",
    })
  : undefined;

afterAll(async () => {
  await pool?.end();
});

describe.skipIf(!databaseUrl || !pool || !testConfig)("PostgreSQL startup", () => {
  it("starts two hubs together and keeps audit rows immutable", async () => {
    if (!testConfig || !pool) throw new Error("PostgreSQL test configuration is missing");
    const hubs = [createHub(testConfig), createHub(testConfig)];
    try {
      await Promise.all(
        hubs.map((hub) => hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 })),
      );
      const readyResponses = await Promise.all(
        hubs.map((hub) => {
          const address = hub.server.server.address();
          if (!address || typeof address === "string") throw new Error("Hub did not bind a TCP port");
          return fetch(`http://127.0.0.1:${(address as AddressInfo).port}/readyz`);
        }),
      );
      expect(readyResponses.map((response) => response.status)).toEqual([200, 200]);

      const insert = await pool.query(
        "INSERT INTO audit_log (actor_kind, action) VALUES ($1, $2) RETURNING id",
        ["system", "migration_integration_check"],
      );
      const auditId = insert.rows[0]?.id;
      if (auditId === undefined) throw new Error("Audit row was not inserted");
      try {
        await expect(
          pool.query("UPDATE audit_log SET action = $1 WHERE id = $2", ["changed", auditId]),
        ).rejects.toThrow("audit_log rows cannot change");
      } finally {
        await pool.query("DELETE FROM audit_log WHERE id = $1", [auditId]);
      }
    } finally {
      await Promise.all(hubs.map((hub) => hub.stop()));
    }
  });
});
