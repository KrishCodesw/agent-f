import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { generateSync } from "otplib";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import { encryptTotpSecret, hashPassword, makeTotpSecret, SESSION_COOKIE } from "../src/auth.js";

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

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const parsed = CallToolResultSchema.parse(result);
  const text = parsed.content.find((part) => part.type === "text")?.text;
  if (text === undefined) throw new Error("MCP result has no text content");
  return text;
}

describeWithDatabase("M8 MCP gateway integration", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";
  let agentId = "";
  let token = "";
  let operatorId = "";
  let operatorEmail = "";
  let operatorSecret = "";
  let cookies = "";
  let csrf = "";
  let client: Client;
  let clientTransport: StreamableHTTPClientTransport;
  const clients: Client[] = [];

  beforeAll(async () => {
    if (!pool || !config) throw new Error("TEST_DATABASE_URL is required");
    process.env.TOTP_ENC_KEY = config.TOTP_ENC_KEY;
    process.env.SESSION_SECRET = config.SESSION_SECRET;
    hub = createHub(config);
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);
    agentId = randomUUID();
    await pool.query(
      "INSERT INTO agents (id, name, kind, lane, host_label) VALUES ($1, $2, 'mcp_generic', 'C', 'm8-test')",
      [agentId, `m8-agent-${agentId}`],
    );
    token = `ahm_${randomBytes(32).toString("base64url")}`;
    await pool.query(
      "INSERT INTO credentials (agent_id, kind, token_hash, expires_at) VALUES ($1, 'mcp', $2, now() + interval '1 day')",
      [agentId, createHash("sha256").update(token).digest()],
    );

    operatorId = randomUUID();
    operatorEmail = `m8-${operatorId}@example.com`;
    operatorSecret = makeTotpSecret();
    await pool.query(
      `INSERT INTO operators (id, email, password_hash, totp_secret_enc, role)
       VALUES ($1, $2, $3, $4, 'operator')`,
      [operatorId, operatorEmail, await hashPassword("M8IntegrationPass1!"), await encryptTotpSecret(operatorSecret)],
    );
    const login = await fetch(`${base}/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: operatorEmail, password: "M8IntegrationPass1!", code: generateSync({ secret: operatorSecret }) }),
    });
    if (!login.ok) throw new Error(`operator login failed: ${login.status}`);
    const loginBody = await login.json() as { csrfToken: string };
    csrf = loginBody.csrfToken;
    cookies = ((login.headers as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [])
      .filter((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`) || cookie.startsWith(`${SESSION_COOKIE}.sig=`))
      .map((cookie) => cookie.split(";")[0])
      .join("; ");

    client = new Client({ name: "m8-integration-client", version: "1.0.0" });
    clients.push(client);
    clientTransport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    for (const activeClient of clients) await activeClient.close().catch(() => undefined);
    await hub?.stop();
    if (pool) {
      if (agentId) await pool.query("DELETE FROM agents WHERE id = $1", [agentId]);
      if (operatorId) await pool.query("DELETE FROM operators WHERE id = $1", [operatorId]);
      await pool.end();
    }
  });

  it("serves the six tools and routes task, message, status and approval events", async () => {
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
      "complete_task", "get_next_task", "report_progress", "report_status", "request_approval", "send_message",
    ]);

    const task = await pool!.query<{ id: string }>(
      "INSERT INTO tasks (agent_id, prompt, created_by) VALUES ($1, 'inspect the test fixture', $2) RETURNING id",
      [agentId, operatorId],
    );
    const taskId = task.rows[0]!.id;
    const message = await pool!.query<{ id: string }>(
      `INSERT INTO messages (agent_id, direction, via, body, operator_id)
       VALUES ($1, 'operator_to_agent', 'text', 'please report progress', $2) RETURNING id`,
      [agentId, operatorId],
    );

    const next = JSON.parse(textOf(await client.callTool({ name: "get_next_task", arguments: {} }))) as {
      taskId: string;
      prompt: string;
      operatorMessages: Array<{ id: string; text: string }>;
    };
    expect(next).toMatchObject({ taskId, prompt: "inspect the test fixture" });
    expect(next.operatorMessages).toEqual([expect.objectContaining({ id: message.rows[0]!.id, text: "please report progress" })]);
    const delivered = await pool!.query("SELECT delivered_at FROM messages WHERE id = $1", [message.rows[0]!.id]);
    expect(delivered.rows[0]?.delivered_at).not.toBeNull();

    expect(JSON.parse(textOf(await client.callTool({ name: "report_status", arguments: { state: "working", detail: "reading fixture" } })))).toEqual({ ok: true });
    expect(JSON.parse(textOf(await client.callTool({ name: "report_progress", arguments: { taskId, text: "fixture read" } })))).toEqual({ ok: true });
    expect(JSON.parse(textOf(await client.callTool({ name: "send_message", arguments: { text: "fixture is valid" } })))).toEqual({ ok: true });

    const pendingApproval = client.callTool({
      name: "request_approval",
      arguments: { tool: "Bash", input: { command: "echo m8" }, reason: "integration test" },
    });
    const approval = await vi.waitFor(async () => {
      const result = await pool!.query<{ id: string }>(
        "SELECT id FROM approvals WHERE agent_id = $1 AND state = 'pending' ORDER BY requested_at DESC LIMIT 1",
        [agentId],
      );
      if (!result.rows[0]) throw new Error("approval request is not recorded");
      return result.rows[0];
    }, { timeout: 5000, interval: 50 });
    const decision = await fetch(`${base}/v1/approvals/${approval.id}/decision`, {
      method: "POST",
      headers: { Cookie: cookies, "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify({ decision: "approved" }),
    });
    expect(decision.status).toBe(200);
    expect(JSON.parse(textOf(await pendingApproval))).toEqual({ decision: "approved" });

    const completion = await client.callTool({
      name: "complete_task",
      arguments: { taskId, outcome: "succeeded", summary: "done" },
    });
    expect(completion.isError).toBeFalsy();
    expect(JSON.parse(textOf(completion))).toEqual({ ok: true });
    const completedTask = await pool!.query<{ state: string }>("SELECT state FROM tasks WHERE id = $1", [taskId]);
    expect(completedTask.rows[0]?.state).toBe("succeeded");
    const events = await pool!.query<{ type: string; source: string }>(
      "SELECT type, source FROM events WHERE agent_id = $1 ORDER BY seq",
      [agentId],
    );
    expect(events.rows.map((event) => event.type)).toEqual(expect.arrayContaining([
      "task.started", "agent.status", "message.final", "task.finished", "approval.requested", "approval.decided",
    ]));
    expect(events.rows.filter((event) => ["task.started", "agent.status", "message.final", "task.finished"].includes(event.type)).every((event) => event.source === "agent")).toBe(true);
  }, 15_000);

  it("serializes concurrent task claims for one MCP agent", async () => {
    const activeBefore = await pool!.query<{ id: string }>(
      "SELECT id FROM tasks WHERE agent_id = $1 AND state = 'running'",
      [agentId],
    );
    expect(activeBefore.rows).toHaveLength(0);
    const queued = await pool!.query<{ id: string }>(
      `INSERT INTO tasks (agent_id, prompt, created_by)
       VALUES ($1, 'concurrent task one', $2), ($1, 'concurrent task two', $2) RETURNING id`,
      [agentId, operatorId],
    );
    const results = await Promise.all([
      client.callTool({ name: "get_next_task", arguments: {} }),
      client.callTool({ name: "get_next_task", arguments: {} }),
    ]);
    const claimed = results.map((result) => JSON.parse(textOf(result)) as { taskId: string });
    const claimedIds = claimed.filter((result) => result.taskId !== "none").map((result) => result.taskId);
    expect(claimedIds).toHaveLength(1);
    const runningId = claimedIds[0]!;
    const remainingId = queued.rows.find((task) => task.id !== runningId)!.id;

    await client.callTool({ name: "complete_task", arguments: { taskId: runningId, outcome: "succeeded", summary: "done" } });
    const next = JSON.parse(textOf(await client.callTool({ name: "get_next_task", arguments: {} }))) as { taskId: string };
    expect(next.taskId).toBe(remainingId);
    await client.callTool({ name: "complete_task", arguments: { taskId: remainingId, outcome: "succeeded", summary: "done" } });
  }, 10_000);

  it("leaves operator messages undelivered when task-start event recording fails", async () => {
    const prompt = `m8-event-failure-${randomUUID()}`;
    const task = await pool!.query<{ id: string }>(
      "INSERT INTO tasks (agent_id, prompt, created_by) VALUES ($1, $2, $3) RETURNING id",
      [agentId, prompt, operatorId],
    );
    const message = await pool!.query<{ id: string }>(
      `INSERT INTO messages (agent_id, direction, via, body, operator_id)
       VALUES ($1, 'operator_to_agent', 'text', 'keep for retry', $2) RETURNING id`,
      [agentId, operatorId],
    );
    const ingest = vi.spyOn(hub.eventPipeline, "ingest").mockResolvedValue({
      kind: "reject",
      code: "test_reject",
      expectedAgentSeq: 1,
    });
    try {
      const result = await client.callTool({ name: "get_next_task", arguments: {} });
      expect(result.isError).toBe(true);
    } finally {
      ingest.mockRestore();
    }
    const state = await pool!.query<{ state: string }>("SELECT state FROM tasks WHERE id = $1", [task.rows[0]!.id]);
    const delivered = await pool!.query<{ delivered_at: Date | null }>("SELECT delivered_at FROM messages WHERE id = $1", [message.rows[0]!.id]);
    expect(state.rows[0]?.state).toBe("queued");
    expect(delivered.rows[0]?.delivered_at).toBeNull();
    await pool!.query("DELETE FROM tasks WHERE id = $1", [task.rows[0]!.id]);
    await pool!.query("DELETE FROM messages WHERE id = $1", [message.rows[0]!.id]);
  }, 10_000);

  it("marks an idle lane C agent offline after 120 seconds and closes revoked credentials", async () => {
    await vi.waitFor(async () => {
      const result = await pool!.query<{ state: string }>("SELECT state FROM agents WHERE id = $1", [agentId]);
      if (result.rows[0]?.state !== "offline") throw new Error("lane C agent is still online");
    }, { timeout: 135_000, interval: 1000 });

    const sessionId = clientTransport.sessionId;
    if (!sessionId) throw new Error("MCP client has no session id");
    const revokedAt = Date.now();
    await pool!.query("UPDATE credentials SET revoked_at = now() WHERE agent_id = $1 AND kind = 'mcp'", [agentId]);
    await new Promise((resolve) => setTimeout(resolve, 1250));
    const replacementToken = `ahm_${randomBytes(32).toString("base64url")}`;
    await pool!.query(
      "UPDATE credentials SET revoked_at = NULL, token_hash = $2 WHERE agent_id = $1 AND kind = 'mcp'",
      [agentId, createHash("sha256").update(replacementToken).digest()],
    );
    const staleSession = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${replacementToken}`,
        "MCP-Session-ID": sessionId,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method: "ping" }),
    });
    expect(staleSession.status).toBe(404);
    expect(Date.now() - revokedAt).toBeLessThan(5000);
  }, 145_000);
});
