import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { auditLog } from "./audit.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  AgentEventSchema,
  McpBearerTokenSchema,
  McpCompleteTaskInputSchema,
  McpGetNextTaskInputSchema,
  McpReportProgressInputSchema,
  McpReportStatusInputSchema,
  McpRequestApprovalInputSchema,
  McpSessionIdSchema,
  McpSendMessageInputSchema,
  type AgentEvent,
} from "../../shared/src/schemas.js";
import type { EventPipeline } from "./event-pipeline.js";
import type { PresenceLease, PresenceTracker } from "./presence.js";

interface CredentialRow {
  id: string;
  agent_id: string;
  token_hash: Buffer;
  revoked_at: Date | null;
  expires_at: Date;
  lane: string;
  disabled_at: Date | null;
}

interface McpSession {
  agentId: string;
  credentialId: string;
  transport: StreamableHTTPServerTransport;
  mcp: McpServer;
  lease: PresenceLease;
  lastToolCall: number;
  closed: boolean;
}

interface TaskRow {
  id: string;
  prompt: string;
}

const MAX_CALLS_PER_SECOND = 30;
const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function authorization(request: FastifyRequest): string | null {
  const value = request.headers.authorization;
  if (typeof value !== "string") return null;
  const match = /^Bearer (.+)$/.exec(value);
  if (!match?.[1]) return null;
  const parsed = McpBearerTokenSchema.safeParse(match[1]);
  return parsed.success ? parsed.data : null;
}

async function lookupCredential(pool: Pool, token: string): Promise<CredentialRow | null> {
  const digest = createHash("sha256").update(token).digest();
  const result = await pool.query<CredentialRow>(
    `SELECT credential.id, credential.agent_id, credential.token_hash,
            credential.revoked_at, credential.expires_at, agent.lane, agent.disabled_at
     FROM credentials AS credential JOIN agents AS agent ON agent.id = credential.agent_id
     WHERE credential.token_hash = $1 AND credential.kind = 'mcp'`,
    [digest],
  );
  const row = result.rows[0];
  if (!row || row.token_hash.length !== digest.length || !timingSafeEqual(digest, row.token_hash)) return null;
  if (row.revoked_at || new Date(row.expires_at) <= new Date() || row.disabled_at) return null;
  return row;
}

export function registerMcpGateway(
  server: FastifyInstance,
  pool: Pool,
  eventPipeline: EventPipeline,
  presence: PresenceTracker,
): { stop: () => Promise<void> } {
  const sessions = new Map<string, McpSession>();
  const callsByAgent = new Map<string, number[]>();
  const eventChains = new Map<string, Promise<void>>();

  async function dispose(session: McpSession): Promise<void> {
    if (session.closed) return;
    session.closed = true;
    const id = session.transport.sessionId;
    if (id) sessions.delete(id);
    await Promise.allSettled([session.mcp.close(), presence.disconnect(session.lease)]);
  }

  async function closeSession(session: McpSession): Promise<void> {
    if (session.closed) return;
    await session.transport.close().catch(() => undefined);
    await dispose(session);
  }

  async function appendAgentEvent(
    session: McpSession,
    type: string,
    payload: Record<string, unknown>,
    taskId: string | null,
  ): Promise<void> {
    const previous = eventChains.get(session.agentId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(async () => {
      const agentSeq = await eventPipeline.expectedSequence(session.agentId);
      const event: AgentEvent = AgentEventSchema.parse({
        schemaVersion: 1,
        eventId: randomUUID(),
        agentId: session.agentId,
        agentSeq,
        sessionId: session.transport.sessionId ?? null,
        taskId,
        type,
        ts: new Date().toISOString(),
        payload,
      });
      const result = await eventPipeline.ingest(session.agentId, [event]);
      if (result.kind === "reject") throw new Error(`Event rejected: ${result.code}`);
    });
    eventChains.set(session.agentId, current);
    try {
      await current;
    } finally {
      if (eventChains.get(session.agentId) === current) eventChains.delete(session.agentId);
    }
  }

  async function beforeToolCall(session: McpSession): Promise<void> {
    if (session.closed) throw new Error("MCP session is closed");
    const now = Date.now();
    const recent = (callsByAgent.get(session.agentId) ?? []).filter((time) => now - time < 1000);
    if (recent.length >= MAX_CALLS_PER_SECOND) {
      callsByAgent.set(session.agentId, recent);
      throw new Error("MCP tool call limit exceeded (30 calls per second)");
    }
    recent.push(now);
    callsByAgent.set(session.agentId, recent);
    session.lastToolCall = now;
    const revived = await pool.query("UPDATE agents SET state = 'idle' WHERE id = $1 AND state = 'offline' RETURNING id", [session.agentId]);
    if (revived.rowCount) await eventPipeline.refreshAgentGauge();
    await presence.heartbeat(session.lease);
    await pool.query("UPDATE credentials SET last_used_at = now() WHERE id = $1", [session.credentialId]);
  }

  function setupTools(mcp: McpServer, session: McpSession): void {
    mcp.registerTool("report_status", {
      description: "Report the current agent state and a short detail string.",
      inputSchema: McpReportStatusInputSchema,
    }, async ({ state, detail }) => {
      await beforeToolCall(session);
      await appendAgentEvent(session, "agent.status", { state, detail }, null);
      return textResult({ ok: true });
    });

    mcp.registerTool("report_progress", {
      description: "Report progress on a running task.",
      inputSchema: McpReportProgressInputSchema,
    }, async ({ taskId, text }) => {
      await beforeToolCall(session);
      const task = await pool.query("SELECT id FROM tasks WHERE id = $1 AND agent_id = $2 AND state = 'running'", [taskId, session.agentId]);
      if (!task.rowCount) throw new Error("Task is not running for this agent");
      await appendAgentEvent(session, "message.final", { role: "assistant", text, truncated: false }, taskId);
      return textResult({ ok: true });
    });

    mcp.registerTool("get_next_task", {
      description: "Get the next queued task and any operator messages.",
      inputSchema: McpGetNextTaskInputSchema,
    }, async () => {
      await beforeToolCall(session);
      const client = await pool.connect();
      let transactionOpen = false;
      let task: TaskRow | undefined;
      let operatorMessages: Array<{ id: string; text: string; createdAt: string }> = [];
      try {
        await client.query("BEGIN");
        transactionOpen = true;
        await client.query("SELECT id FROM agents WHERE id = $1 FOR UPDATE", [session.agentId]);
        const running = await client.query<{ id: string }>(
          "SELECT id FROM tasks WHERE agent_id = $1 AND state = 'running' LIMIT 1",
          [session.agentId],
        );
        if (!running.rowCount) {
          const queued = await client.query<TaskRow>(
            `SELECT id, prompt FROM tasks WHERE agent_id = $1 AND state = 'queued'
             ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
            [session.agentId],
          );
          task = queued.rows[0];
          if (task) {
            await client.query(
              "UPDATE tasks SET state = 'running', started_at = COALESCE(started_at, now()) WHERE id = $1 AND state = 'queued'",
              [task.id],
            );
          }
        }
        await client.query("COMMIT");
        transactionOpen = false;
      } catch (error) {
        if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      if (task) {
        try {
          await appendAgentEvent(session, "task.started", { prompt: task.prompt }, task.id);
        } catch (error) {
          await pool.query(
            "UPDATE tasks SET state = 'queued', started_at = NULL WHERE id = $1 AND state = 'running'",
            [task.id],
          ).catch(() => undefined);
          throw error;
        }
      }
      const delivered = await pool.query<{ id: string; body: string; created_at: Date }>(
        `WITH pending AS (
           SELECT id FROM messages
           WHERE agent_id = $1 AND direction = 'operator_to_agent' AND delivered_at IS NULL
           ORDER BY created_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
         )
         UPDATE messages AS message SET delivered_at = now()
         FROM pending WHERE message.id = pending.id
         RETURNING message.id, message.body, message.created_at`,
        [session.agentId],
      );
      operatorMessages = delivered.rows
        .sort((left, right) => left.created_at.getTime() - right.created_at.getTime() || left.id.localeCompare(right.id))
        .map((message) => ({
          id: message.id,
          text: message.body,
          createdAt: new Date(message.created_at).toISOString(),
        }));
      return textResult(task ? { taskId: task.id, prompt: task.prompt, operatorMessages } : { taskId: "none", operatorMessages });
    });

    mcp.registerTool("complete_task", {
      description: "Complete a running task with its outcome and summary.",
      inputSchema: McpCompleteTaskInputSchema,
    }, async ({ taskId, outcome, summary }) => {
      await beforeToolCall(session);
      const task = await pool.query("SELECT id FROM tasks WHERE id = $1 AND agent_id = $2 AND state = 'running'", [taskId, session.agentId]);
      if (!task.rowCount) throw new Error("Task is not running for this agent");
      await appendAgentEvent(session, "task.finished", {
        outcome,
        summary,
        costUsd: 0,
        durationMs: 0,
      }, taskId);
      return textResult({ ok: true });
    });

    mcp.registerTool("send_message", {
      description: "Send a message to the operator.",
      inputSchema: McpSendMessageInputSchema,
    }, async ({ text }) => {
      await beforeToolCall(session);
      const running = await pool.query<{ id: string }>(
        "SELECT id FROM tasks WHERE agent_id = $1 AND state = 'running' ORDER BY started_at DESC LIMIT 1",
        [session.agentId],
      );
      const taskId = running.rows[0]?.id ?? null;
      await pool.query(
        `INSERT INTO messages (agent_id, direction, via, body)
         VALUES ($1, 'agent_to_operator', 'text', $2)`,
        [session.agentId, text],
      );
      await appendAgentEvent(session, "message.final", { role: "assistant", text, truncated: false }, taskId);
      return textResult({ ok: true });
    });

    mcp.registerTool("request_approval", {
      description: "Request operator approval. Waits for a decision for up to 10 minutes.",
      inputSchema: McpRequestApprovalInputSchema,
    }, async ({ tool, input, reason }) => {
      await beforeToolCall(session);
      const running = await pool.query<{ id: string }>(
        "SELECT id FROM tasks WHERE agent_id = $1 AND state = 'running' ORDER BY started_at DESC LIMIT 1",
        [session.agentId],
      );
      const taskId = running.rows[0]?.id ?? null;
      const approvalId = randomUUID();
      const expiresAt = new Date(Date.now() + APPROVAL_TIMEOUT_MS);
      await pool.query(
        `INSERT INTO approvals (id, agent_id, task_id, tool_name, input, reason, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [approvalId, session.agentId, taskId, tool, JSON.stringify(input), reason, expiresAt],
      );
      await eventPipeline.recordApprovalRequested(session.agentId, taskId, {
        approvalId,
        tool,
        input,
        reason,
        expiresAt: expiresAt.toISOString(),
      });
      let lastKeepalive = Date.now();
      while (Date.now() < expiresAt.getTime()) {
        if (session.closed) throw new Error("MCP session closed while approval was pending");
        const result = await pool.query<{ state: string }>("SELECT state FROM approvals WHERE id = $1", [approvalId]);
        const state = result.rows[0]?.state;
        if (state && state !== "pending") return textResult({ decision: state });
        if (Date.now() - lastKeepalive >= 60_000) {
          await presence.heartbeat(session.lease);
          lastKeepalive = Date.now();
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(500, Math.max(1, expiresAt.getTime() - Date.now()))));
      }
      return textResult({ decision: "expired" });
    });
  }

  async function startSession(row: CredentialRow): Promise<McpSession> {
    const lease = await presence.connect(row.agent_id);
    if (lease.lane !== "C") {
      await presence.disconnect(lease);
      throw new Error("MCP credentials require a lane C agent");
    }
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      enableJsonResponse: true,
    });
    const mcp = new McpServer({ name: "agent-hub", version: "1.0.0" });
    const session: McpSession = {
      agentId: row.agent_id,
      credentialId: row.id,
      transport,
      mcp,
      lease,
      lastToolCall: Date.now(),
      closed: false,
    };
    setupTools(mcp, session);
    transport.onclose = () => void dispose(session);
    await mcp.connect(transport);
    await auditLog(pool, "agent", "login_success", row.id, { credential_id: row.id }, row.agent_id);
    return session;
  }

  server.route({
    method: ["GET", "POST", "DELETE"],
    url: "/mcp",
    handler: async (request, reply) => {
      const token = authorization(request);
      if (!token) {
        await auditLog(pool, "system", "mcp_login_failed", request.ip, { reason: "invalid_bearer" });
        return reply.code(401).send({ error: "unauthorized" });
      }
      const row = await lookupCredential(pool, token);
      if (!row) {
        await auditLog(pool, "system", "mcp_login_failed", request.ip, { reason: "invalid_credential" });
        return reply.code(401).send({ error: "unauthorized" });
      }
      if (row.lane !== "C") return reply.code(403).send({ error: "MCP credentials require a lane C agent" });

      const requestedId = request.headers["mcp-session-id"];
      const parsedSessionId = typeof requestedId === "string" ? McpSessionIdSchema.safeParse(requestedId) : undefined;
      if (requestedId !== undefined && !parsedSessionId?.success) return reply.code(404).send({ error: "unknown MCP session" });
      const sessionId = parsedSessionId?.success ? parsedSessionId.data : undefined;
      let session = sessionId ? sessions.get(sessionId) : undefined;
      if (sessionId && (!session || session.credentialId !== row.id || session.agentId !== row.agent_id)) {
        return reply.code(404).send({ error: "unknown MCP session" });
      }
      if (!session) {
        if (request.method !== "POST") return reply.code(400).send({ error: "MCP initialize request required" });
        session = await startSession(row);
      }
      const activeSession = session;
      reply.hijack();
      await activeSession.transport.handleRequest(request.raw, reply.raw, request.body).catch(async (error: unknown) => {
        request.log.error({ err: error }, "MCP transport request failed");
        await activeSession.transport.close().catch(() => undefined);
        await dispose(activeSession);
      });
      const activeId = activeSession.transport.sessionId;
      if (activeId && !activeSession.closed) sessions.set(activeId, activeSession);
      else if (!activeSession.closed) await dispose(activeSession);
    },
  });

  const revocationTimer = setInterval(() => {
    const active = Array.from(sessions.values());
    if (!active.length) return;
    const credentialIds = [...new Set(active.map((session) => session.credentialId))];
    void pool.query<{ id: string }>(
      "SELECT id FROM credentials WHERE id = ANY($1::uuid[]) AND (revoked_at IS NOT NULL OR expires_at <= now())",
      [credentialIds],
    ).then((result) => {
      const revoked = new Set(result.rows.map((row) => row.id));
      for (const session of active) if (revoked.has(session.credentialId)) void closeSession(session);
    }).catch((error: unknown) => server.log.error({ err: error }, "MCP credential sweep failed"));
  }, 1000);

  return {
    stop: async () => {
      clearInterval(revocationTimer);
      await Promise.all(Array.from(sessions.values(), closeSession));
      sessions.clear();
    },
  };
}
