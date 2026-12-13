import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { generateSync } from "otplib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import { hashPassword, makeTotpSecret, encryptTotpSecret, SESSION_COOKIE } from "../src/auth.js";
import type { AddressInfo } from "node:net";
import { ConnectorClient } from "../../connector/src/client.js";
import { Sequencer } from "../../connector/src/sequencer.js";
import { EchoAdapter } from "../../connector/test/EchoAdapter.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;

const testConfig = databaseUrl
  ? parseConfig({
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
    })
  : undefined;

const describeWithDatabase = describe.skipIf(!databaseUrl || !pool || !testConfig);

function addressOf(hub: Awaited<ReturnType<typeof createHub>>): string {
  const address = hub.server.server.address();
  if (!address || typeof address === "string") throw new Error("Hub did not bind a TCP port");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function login(
  base: string,
  email: string,
  password: string,
  totpSecret: string,
): Promise<{ cookies: string; csrfToken: string }> {
  const res = await fetch(`${base}/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, code: generateSync({ secret: totpSecret }) }),
  });
  if (res.status !== 200) throw new Error(`login ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { csrfToken: string };
  const headers = res.headers as { getSetCookie?: () => string[] };
  const parts: string[] = [];
  for (const c of headers.getSetCookie?.() ?? []) {
    const part = c.split(";")[0] ?? "";
    if (part.startsWith(`${SESSION_COOKIE}=`) || part.startsWith(`${SESSION_COOKIE}.sig=`)) {
      parts.push(part);
    }
  }
  return { cookies: parts.join("; "), csrfToken: body.csrfToken };
}

function waitForTaskState(
  agentId: string,
  taskId: string,
  state: string,
  timeoutMs = 5_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for task ${taskId} -> ${state}`)), timeoutMs);
    const poll = async () => {
      try {
        const row = await pool!.query<{ state: string }>("SELECT state FROM tasks WHERE id = $1", [taskId]);
        if (row.rows[0]?.state === state) {
          clearTimeout(timer);
          resolve();
          return;
        }
      } catch {
        // ignore, retry
      }
      setTimeout(poll, 50);
    };
    void poll();
  });
}

describeWithDatabase("M3 commands and tasks integration", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";
  let agentId = "";
  let connectorToken = "";
  let outboxDir = "";
  let sequencer: Sequencer;
  let client: ConnectorClient;
  let adapter: EchoAdapter;
  let cookies = "";
  let csrfToken = "";

  beforeAll(async () => {
    if (!pool || !testConfig) throw new Error("TEST_DATABASE_URL is required");
    process.env.TOTP_ENC_KEY = testConfig.TOTP_ENC_KEY;
    process.env.SESSION_SECRET = testConfig.SESSION_SECRET;
    hub = createHub(testConfig);
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);

    agentId = randomUUID();
    await pool!.query(
      `INSERT INTO agents (id, name, kind, lane, host_label)
       VALUES ($1, $2, 'opencode', 'A', 'm3-integration')`,
      [agentId, `m3-agent-${agentId}`],
    );
    connectorToken = `ahc_${randomUUID().replaceAll("-", "")}`;
    const tokenHash = createHash("sha256").update(connectorToken).digest("hex");
    await pool!.query(
      "INSERT INTO credentials (agent_id, kind, token_hash, expires_at) VALUES ($1, 'connector', $2, now() + interval '1 day')",
      [agentId, tokenHash],
    );

    const operatorId = randomUUID();
    const operatorEmail = `m3-${operatorId}@example.com`;
    const passwordHash = await hashPassword("M3IntegrationPass1!");
    const totpSecret = makeTotpSecret();
    await pool!.query(
      `INSERT INTO operators (id, email, password_hash, totp_secret_enc, role)
       VALUES ($1, $2, $3, $4, 'operator')`,
      [operatorId, operatorEmail, passwordHash, await encryptTotpSecret(totpSecret)],
    );
    const creds = await login(base, operatorEmail, "M3IntegrationPass1!", totpSecret);
    cookies = creds.cookies;
    csrfToken = creds.csrfToken;

    outboxDir = await mkdtemp(join(tmpdir(), "m3-echo-outbox-"));
    sequencer = new Sequencer(agentId, join(outboxDir, "outbox"));
    await sequencer.initialize();
    client = new ConnectorClient({
      url: `${base.replace("http", "ws")}/v1/connector`,
      token: connectorToken,
      connectorVersion: "test",
      kind: "opencode",
      capabilities: [],
      sequencer,
    });
    adapter = new EchoAdapter(agentId, client, sequencer);
    client.onCommand((command) => void adapter.feedCommand(command));
    await adapter.start();
    await client.start();

    // Wait for the adapter's agent.online event to be processed so the agent is idle.
    await vi.waitFor(
      async () => {
        const row = await pool!.query<{ state: string }>("SELECT state FROM agents WHERE id = $1", [agentId]);
        if (row.rows[0]?.state === "idle") return;
        throw new Error("agent not online");
      },
      { timeout: 5000, interval: 50 },
    );
  });

  afterEach(async () => {
    // Let any in-flight echo task reach a terminal state so tests stay isolated.
    await vi.waitFor(
      async () => {
        const row = await pool!.query<{ state: string }>("SELECT state FROM agents WHERE id = $1", [agentId]);
        if (row.rows[0]?.state === "idle") return;
        throw new Error("agent not idle");
      },
      { timeout: 5000, interval: 50 },
    );
  });

  afterAll(async () => {
    await client?.stop();
    await sequencer?.close();
    await hub?.stop();
    if (pool) {
      if (agentId) await pool!.query("DELETE FROM agents WHERE id = $1", [agentId]);
      await pool!.query("DELETE FROM operators WHERE email LIKE 'm3-%@example.com'");
      await pool.end();
    }
    if (outboxDir) await rm(outboxDir, { recursive: true, force: true });
  });

  it("starts a task and drives it to succeeded via the connector", async () => {
    const res = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "hello echo" }),
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { id: string; state: string };
    expect(body.state).toBe("queued");
    await waitForTaskState(agentId, body.id, "succeeded");
    const task = await pool!.query<{ state: string; summary: string }>(
      "SELECT state, summary FROM tasks WHERE id = $1",
      [body.id],
    );
    expect(task.rows[0]!.state).toBe("succeeded");
  });

  it("sends a message to a running task", async () => {
    const start = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "msg test" }),
    });
    expect(start.status).toBe(202);
    const { id: taskId } = (await start.json()) as { id: string };
    await waitForTaskState(agentId, taskId, "running");

    const msg = await fetch(`${base}/v1/agents/${agentId}/messages`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ text: "ping", via: "text" }),
    });
    expect(msg.status).toBe(202);
  });

  it("interrupts a running task", async () => {
    const start = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "interrupt me" }),
    });
    expect(start.status).toBe(202);
    const { id: taskId } = (await start.json()) as { id: string };
    await waitForTaskState(agentId, taskId, "running");

    const int = await fetch(`${base}/v1/agents/${agentId}/interrupt`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "X-CSRF-Token": csrfToken,
      },
    });
    expect(int.status).toBe(202);
    await waitForTaskState(agentId, taskId, "cancelled");
  });

  it("fails a command when no result arrives within 10s (ack timeout)", async () => {
    // The adapter receives the command but deliberately does not reply.
    adapter.silentNextCommand();
    const start = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "no-reply" }),
    });
    expect(start.status).toBe(504);
    const body = (await start.json()) as { type: string };
    expect(body.type).toBe("command_timeout");
  });

  it("rejects a second task while one is running (agent_busy)", async () => {
    const start = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "busy" }),
    });
    expect(start.status).toBe(202);
    const { id: taskId } = (await start.json()) as { id: string };
    await waitForTaskState(agentId, taskId, "running");

    const busy = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "second" }),
    });
    expect(busy.status).toBe(409);
  });

  it("rejects a task for an offline agent (409)", async () => {
    await pool!.query("UPDATE agents SET state = 'offline' WHERE id = $1", [agentId]);
    const res = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "offline" }),
    });
    expect(res.status).toBe(409);
    await pool!.query("UPDATE agents SET state = 'idle' WHERE id = $1", [agentId]);
  });

  it("rejects a task for a disabled agent (409)", async () => {
    await pool!.query("UPDATE agents SET disabled_at = now() WHERE id = $1", [agentId]);
    const res = await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "disabled" }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { type: string };
    expect(body.type).toBe("agent_disabled");
    await pool!.query("UPDATE agents SET disabled_at = null WHERE id = $1", [agentId]);
  });

  it("ignores a repeated commandId", async () => {
    const before = adapter.startCount;
    const taskId = randomUUID();
    const command = {
      commandId: "dup-cmd-1",
      type: "start_task" as const,
      payload: { taskId, prompt: "repeat" },
    };
    await adapter.feedCommand(command);
    // Redeliver the same commandId: the adapter must ignore it and not start again.
    await adapter.feedCommand(command);
    await vi.waitFor(async () => {
      expect(adapter.startCount).toBe(before + 1);
    }, { timeout: 3_000, interval: 50 });
    // Let the first echo finish so the agent is idle again, then a new commandId runs.
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    await adapter.feedCommand({
      commandId: "dup-cmd-2",
      type: "start_task" as const,
      payload: { taskId: randomUUID(), prompt: "repeat" },
    });
    await vi.waitFor(async () => {
      expect(adapter.startCount).toBe(before + 2);
    }, { timeout: 3_000, interval: 50 });
  });

  it("writes audit rows for commands", async () => {
    await fetch(`${base}/v1/agents/${agentId}/tasks`, {
      method: "POST",
      headers: {
        Cookie: cookies,
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({ prompt: "audit" }),
    });
    await vi.waitFor(async () => {
      const rows = await pool!.query(
        "SELECT count(*)::text AS c FROM audit_log WHERE action = 'command'",
      );
      expect(Number(rows.rows[0]!.c)).toBeGreaterThan(0);
    }, { timeout: 3_000, interval: 50 });
  });
});
