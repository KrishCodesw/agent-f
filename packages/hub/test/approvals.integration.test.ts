import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { generateSync } from "otplib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import { encryptTotpSecret, hashPassword, makeTotpSecret, SESSION_COOKIE } from "../src/auth.js";
import { ConnectorClient } from "../../connector/src/client.js";
import { Sequencer } from "../../connector/src/sequencer.js";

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

async function login(base: string, email: string, totpSecret: string): Promise<{ cookies: string; csrf: string }> {
  const response = await fetch(`${base}/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "M6IntegrationPass1!", code: generateSync({ secret: totpSecret }) }),
  });
  if (!response.ok) throw new Error(`login failed: ${response.status}`);
  const result = await response.json() as { csrfToken: string };
  const headers = response.headers as { getSetCookie?: () => string[] };
  return { cookies: (headers.getSetCookie?.() ?? []).filter((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`) || cookie.startsWith(`${SESSION_COOKIE}.sig=`)).map((cookie) => cookie.split(";")[0]).join("; "), csrf: result.csrfToken };
}

describeWithDatabase("M6 approvals integration", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";
  let agentId = "";
  let token = "";
  let directory = "";
  let connector: ConnectorClient;
  let sequencer: Sequencer;
  let operator: { cookies: string; csrf: string };
  let viewer: { cookies: string; csrf: string };
  const createdEmails: string[] = [];
  let receivedDecision: string | undefined;
  let restartApprovalId: string | undefined;

  beforeAll(async () => {
    if (!pool || !config) throw new Error("TEST_DATABASE_URL is required");
    process.env.TOTP_ENC_KEY = config.TOTP_ENC_KEY;
    process.env.SESSION_SECRET = config.SESSION_SECRET;
    hub = createHub(config);
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);
    agentId = randomUUID();
    await pool.query("INSERT INTO agents (id, name, kind, lane, host_label) VALUES ($1, $2, 'opencode', 'A', 'm6-test')", [agentId, `m6-agent-${agentId}`]);
    token = `ahc_${randomUUID().replaceAll("-", "")}`;
    await pool.query("INSERT INTO credentials (agent_id, kind, token_hash, expires_at) VALUES ($1, 'connector', $2, now() + interval '1 day')", [agentId, createHash("sha256").update(token).digest("hex")]);

    const makeOperator = async (role: "operator" | "viewer"): Promise<{ cookies: string; csrf: string }> => {
      const id = randomUUID();
      const email = `m6-${role}-${id}@example.com`;
      createdEmails.push(email);
      const secret = makeTotpSecret();
      await pool!.query("INSERT INTO operators (id, email, password_hash, totp_secret_enc, role) VALUES ($1, $2, $3, $4, $5)", [id, email, await hashPassword("M6IntegrationPass1!"), await encryptTotpSecret(secret), role]);
      return login(base, email, secret);
    };
    operator = await makeOperator("operator");
    viewer = await makeOperator("viewer");

    directory = await mkdtemp(join(tmpdir(), "m6-approval-outbox-"));
    sequencer = new Sequencer(agentId, join(directory, "outbox"));
    await sequencer.initialize();
    connector = new ConnectorClient({
      url: `${base.replace("http", "ws")}/v1/connector`, token,
      connectorVersion: "test", kind: "opencode", capabilities: [], sequencer,
    });
    connector.onCommand((command) => {
      if (command.type === "approval_decision") {
        if (command.payload.approvalId === restartApprovalId) receivedDecision = String(command.payload.decision);
        connector.sendResult(command.commandId, "accepted");
      }
    });
    await connector.start();
  });

  afterAll(async () => {
    await connector?.stop();
    await sequencer?.close();
    await hub?.stop();
    if (pool) {
      if (agentId) await pool.query("DELETE FROM agents WHERE id = $1", [agentId]);
      if (createdEmails.length) await pool.query("DELETE FROM operators WHERE email = ANY($1)", [createdEmails]);
      await pool.end();
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function addApproval(ttlSeconds = 60): Promise<string> {
    const id = randomUUID();
    await pool!.query("INSERT INTO approvals (id, agent_id, tool_name, input, reason, expires_at) VALUES ($1, $2, 'Bash', '{}', 'test', now() + ($3 * interval '1 second'))", [id, agentId, ttlSeconds]);
    return id;
  }

  it("allows one concurrent decision and rejects the other", async () => {
    const id = await addApproval();
    const decide = (decision: string) => fetch(`${base}/v1/approvals/${id}/decision`, {
      method: "POST", headers: { Cookie: operator.cookies, "Content-Type": "application/json", "X-CSRF-Token": operator.csrf },
      body: JSON.stringify({ decision }),
    });
    const results = await Promise.all([decide("approved"), decide("denied")]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const history = await fetch(`${base}/v1/approvals?state=resolved`, { headers: { Cookie: operator.cookies } });
    expect(history.status).toBe(200);
    const body = await history.json() as { approvals: Array<{ id: string; decided_by_email: string | null }> };
    expect(body.approvals.find((approval) => approval.id === id)?.decided_by_email).toBeTruthy();
  });

  it("does not allow a viewer to decide", async () => {
    const id = await addApproval();
    const response = await fetch(`${base}/v1/approvals/${id}/decision`, {
      method: "POST", headers: { Cookie: viewer.cookies, "Content-Type": "application/json", "X-CSRF-Token": viewer.csrf },
      body: JSON.stringify({ decision: "approved" }),
    });
    expect(response.status).toBe(403);
  });

  it("expires an undecided approval", async () => {
    restartApprovalId = await addApproval(1);
    await vi.waitFor(async () => {
      const result = await pool!.query<{ state: string }>("SELECT state FROM approvals WHERE id = $1", [restartApprovalId]);
      if (result.rows[0]?.state !== "expired") throw new Error("approval has not expired");
    }, { timeout: 8_000, interval: 100 });
  });

  it("expires a pending approval on hub restart and sends denied after reconnect", async () => {
    restartApprovalId = await addApproval();
    const serverAddress = hub.server.server.address();
    if (!serverAddress || typeof serverAddress === "string") throw new Error("Hub did not bind a TCP port");
    const port = (serverAddress as AddressInfo).port;
    await hub.stop();
    hub = createHub(config!);
    await hub.start({ host: "127.0.0.1", port, metricsPort: 0 });
    base = addressOf(hub);
    await vi.waitFor(async () => {
      const result = await pool!.query<{ state: string; decision_delivered_at: Date | null }>("SELECT state, decision_delivered_at FROM approvals WHERE id = $1", [restartApprovalId]);
      if (result.rows[0]?.state !== "expired") throw new Error("approval has not expired");
      if (receivedDecision !== "denied") throw new Error("agent did not receive denied decision");
      if (!result.rows[0]?.decision_delivered_at) throw new Error("hub did not record decision delivery");
    }, { timeout: 8_000, interval: 100 });
  });
});
