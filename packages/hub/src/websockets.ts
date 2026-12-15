import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type WebSocket from "ws";
import type { Pool } from "pg";
import {
  ConnectorApprovalRequestSchema,
  ConnectorEventsSchema,
  ConnectorFrameSchema,
  ConnectorHelloSchema,
  type CommandResult,
} from "../../shared/src/schemas.js";
import { verifyCredential } from "./routes.js";
import { sendApprovalDecision } from "./approval-commands.js";
import { auditLog } from "./audit.js";
import type { DashboardBroadcaster } from "./dashboard.js";
import type { EventPipeline } from "./event-pipeline.js";
import type { PresenceLease, PresenceTracker } from "./presence.js";

declare module "fastify" {
  interface FastifyRequest {
    agentId?: string;
  }
}

type RoleGuard = (request: FastifyRequest, reply: FastifyReply) => Promise<void | unknown>;

export type CommandResultHandler = (agentId: string, result: CommandResult) => void;

export function registerWebSocketRoutes(
  server: FastifyInstance,
  pool: Pool,
  pipeline: EventPipeline,
  dashboard: DashboardBroadcaster,
  presence: PresenceTracker,
  requireDashboardRole: RoleGuard,
  connectorSockets: Map<string, WebSocket>,
  credentialsByAgent: Map<string, string>,
  onCommandResult: CommandResultHandler,
): void {
  server.get(
    "/connector",
    {
      websocket: true,
      preValidation: async (request, reply) => {
        const authorization = request.headers.authorization;
        const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
          ? authorization.slice("Bearer ".length)
          : "";
        const credential = token ? await verifyCredential(pool, token) : null;
        if (!credential || credential.kind !== "connector") {
          reply.code(401).send({ type: "unauthenticated", title: "Invalid connector credential", status: 401 });
          return;
        }
        request.agentId = credential.agentId;
      },
    },
    (socket, request) =>
      handleConnector(socket, request, pool, pipeline, presence, connectorSockets, credentialsByAgent, onCommandResult),
  );

  server.get(
    "/ws",
    { websocket: true, preHandler: [requireDashboardRole] },
    (socket) => dashboard.connect(socket),
  );
}

function handleConnector(
  socket: WebSocket,
  request: FastifyRequest,
  pool: Pool,
  pipeline: EventPipeline,
  presence: PresenceTracker,
  connectorSockets: Map<string, WebSocket>,
  credentialsByAgent: Map<string, string>,
  onCommandResult: CommandResultHandler,
): void {
  const agentId = request.agentId;
  const authorization = request.headers.authorization;
  const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";
  if (!agentId || !token) {
    socket.close(1008, "missing connector identity");
    return;
  }

  pipeline.metrics.wsConnections.inc({ kind: "connector" });
  let greeted = false;
  let acceptingHello = false;
  let closed = false;
  let lease: PresenceLease | undefined;
  let missedHeartbeats = 0;
  let frameWindowStart = Date.now();
  let frameCount = 0;
  const helloTimeout = setTimeout(() => socket.close(1008, "hello required"), 5_000);
  let heartbeat: NodeJS.Timeout | undefined;

  const finish = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(helloTimeout);
    if (heartbeat) clearInterval(heartbeat);
    pipeline.metrics.wsConnections.dec({ kind: "connector" });
    if (connectorSockets.get(agentId) === socket) connectorSockets.delete(agentId);
    credentialsByAgent.delete(agentId);
    if (lease) void presence.disconnect(lease).catch(() => undefined);
  };

  socket.on("close", finish);
  socket.on("error", finish);
  socket.on("message", (data) => {
    const now = Date.now();
    if (now - frameWindowStart >= 1_000) {
      frameWindowStart = now;
      frameCount = 0;
    }
    frameCount += 1;
    if (frameCount > 200) {
      socket.close(4008, "connector frame rate exceeded");
      return;
    }

    let value: unknown;
    try {
      value = JSON.parse(data.toString());
    } catch {
      value = null;
    }
    const candidate = value as { t?: unknown; events?: unknown } | null;
    const candidateEvents = candidate?.events;
    if (
      candidate?.t === "events" &&
      Array.isArray(candidateEvents) &&
      (candidateEvents.length === 0 || candidateEvents.length > 100)
    ) {
      void pipeline.expectedSequence(agentId).then((expectedAgentSeq) => {
        if (socket.readyState === socket.OPEN) {
          socket.send(JSON.stringify({ t: "reject", code: "batch_size", expectedAgentSeq }));
        }
      });
      return;
    }
    const parsed = ConnectorFrameSchema.safeParse(value);
    if (!parsed.success) {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ t: "reject", code: "schema", expectedAgentSeq: 0 }));
      }
      return;
    }
    const frame = parsed.data;
    if (!greeted) {
      const hello = ConnectorHelloSchema.safeParse(frame);
      if (!hello.success || acceptingHello) {
        socket.close(1008, "hello required");
        return;
      }
      acceptingHello = true;
      void acceptConnector(hello.data.kind).then(async (accepted) => {
        if (!accepted || socket.readyState !== socket.OPEN) {
          socket.close(1008, "agent unavailable or kind mismatch");
          return;
        }
        greeted = true;
        clearTimeout(helloTimeout);
        const tokenHash = createHash("sha256").update(token).digest("hex");
        await pool.query("UPDATE credentials SET last_used_at = now() WHERE token_hash = $1", [tokenHash]);
        credentialsByAgent.set(agentId, tokenHash);
        const expectedAgentSeq = await pipeline.expectedSequence(agentId);
        if (socket.readyState !== socket.OPEN) return;
        const policyClient = await pool.connect();
        let policyLock = false;
        try {
          await policyClient.query("SELECT pg_advisory_lock($1)", [1095193936]);
          policyLock = true;
          const policies = await policyClient.query(
            "SELECT agent_id AS \"agentId\", tool_pattern AS \"toolPattern\", decision, priority FROM policies WHERE agent_id IS NULL OR agent_id = $1 ORDER BY priority",
            [agentId],
          );
          if (socket.readyState !== socket.OPEN) return;
          connectorSockets.set(agentId, socket);
          socket.send(JSON.stringify({ t: "ready", expectedAgentSeq, heartbeatSec: 10 }));
          socket.send(JSON.stringify({ t: "policies", policies: policies.rows }));
        } finally {
          if (policyLock) await policyClient.query("SELECT pg_advisory_unlock($1)", [1095193936]).catch(() => undefined);
          policyClient.release();
        }
        const newLease = await presence.connect(agentId);
        if (socket.readyState !== socket.OPEN) {
          await presence.disconnect(newLease);
          return;
        }
        lease = newLease;
        const decided = await pool.query<{ id: string; state: "approved" | "denied" | "expired"; decided_by: string | null }>(
          "SELECT id, state, decided_by FROM approvals WHERE agent_id = $1 AND state <> 'pending' AND decision_delivered_at IS NULL ORDER BY requested_at",
          [agentId],
        );
        for (const approval of decided.rows) {
          const decision = approval.state === "approved" ? "approved" : "denied";
          await sendApprovalDecision(pool, socket, agentId, approval.id, decision, approval.decided_by);
        }
        if (socket.readyState !== socket.OPEN) return;
        heartbeat = setInterval(() => {
          missedHeartbeats += 1;
          if (missedHeartbeats >= 3) {
            socket.close(1001, "heartbeat timeout");
            return;
          }
          void verifyCredential(pool, token).then((credential) => {
            if (!credential || credential.agentId !== agentId) socket.close(1008, "credential expired or revoked");
            else if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ t: "ping" }));
          });
        }, 10_000);
      }).catch(() => socket.close(1011, "connector setup failed"));
      return;
    }

    if (frame.t === "pong") {
      missedHeartbeats = 0;
      if (lease) void presence.heartbeat(lease).catch(() => socket.close(1011, "presence update failed"));
      return;
    }
    if (frame.t === "ping") {
      socket.send(JSON.stringify({ t: "pong" }));
      return;
    }
    if (frame.t === "result") {
      onCommandResult(agentId, frame.result);
      return;
    }
    if (frame.t === "approval_request") {
      const parsed = ConnectorApprovalRequestSchema.safeParse(frame);
      if (!parsed.success) return;
      const { request } = parsed.data;
      const ttl = process.env.NODE_ENV === "test" ? Number(process.env.AH_APPROVAL_TTL_SECONDS ?? "600") : 600;
      const ttlSeconds = Number.isSafeInteger(ttl) && ttl > 0 ? Math.min(ttl, 600) : 600;
      void pool.query<{ id: string; expires_at: Date }>(
        `INSERT INTO approvals (id, agent_id, task_id, tool_name, input, reason, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + ($7 * interval '1 second'))
         ON CONFLICT (id) DO NOTHING RETURNING id, expires_at`,
        [request.approvalId, agentId, request.taskId, request.tool, JSON.stringify(request.input), request.reason, ttlSeconds],
      ).then(async (inserted) => {
        const row = inserted.rows[0];
        if (row) {
          await auditLog(pool, "agent", "approval_request", request.approvalId, {
            agent_id: agentId, task_id: request.taskId, tool: request.tool,
          }, agentId);
          await pipeline.recordApprovalRequested(agentId, request.taskId, {
            approvalId: request.approvalId,
            tool: request.tool,
            input: request.input,
            reason: request.reason,
            expiresAt: new Date(row.expires_at).toISOString(),
          });
        }
      }).catch(() => socket.close(1011, "approval request failed"));
      return;
    }
    if (frame.t !== "events") return;
    if (lease) void presence.heartbeat(lease).catch(() => socket.close(1011, "presence update failed"));
    const batch = ConnectorEventsSchema.safeParse(frame);
    if (!batch.success) {
      socket.send(JSON.stringify({ t: "reject", code: "batch_size", expectedAgentSeq: 0 }));
      return;
    }
    void pipeline.ingest(agentId, batch.data.events).then((result) => {
      if (socket.readyState !== socket.OPEN) return;
      if (result.kind === "ack") socket.send(JSON.stringify({ t: "ack", upToAgentSeq: result.upToAgentSeq }));
      else socket.send(JSON.stringify({
        t: "reject",
        code: result.code,
        expectedAgentSeq: result.expectedAgentSeq,
      }));
    }).catch(() => socket.close(1011, "event write failed"));
  });

  async function acceptConnector(kind: string): Promise<boolean> {
    const result = await pool.query<{ kind: string; disabled_at: Date | null }>(
      "SELECT kind, disabled_at FROM agents WHERE id = $1",
      [agentId],
    );
    const agent = result.rows[0];
    if (!agent || agent.kind !== kind || agent.disabled_at !== null) return false;
    return true;
  }
}
