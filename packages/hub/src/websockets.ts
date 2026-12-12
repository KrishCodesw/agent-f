import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type WebSocket from "ws";
import type { Pool } from "pg";
import {
  ConnectorEventsSchema,
  ConnectorFrameSchema,
  ConnectorHelloSchema,
  type CommandResult,
} from "../../shared/src/schemas.js";
import { verifyCredential } from "./routes.js";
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
      handleConnector(socket, request, pool, pipeline, presence, connectorSockets, onCommandResult),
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
    connectorSockets.delete(agentId);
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
        const newLease = await presence.connect(agentId);
        if (socket.readyState !== socket.OPEN) {
          await presence.disconnect(newLease);
          return;
        }
        lease = newLease;
        connectorSockets.set(agentId, socket);
        const tokenHash = createHash("sha256").update(token).digest("hex");
        await pool.query("UPDATE credentials SET last_used_at = now() WHERE token_hash = $1", [tokenHash]);
        const expectedAgentSeq = await pipeline.expectedSequence(agentId);
        socket.send(JSON.stringify({ t: "ready", expectedAgentSeq, heartbeatSec: 10 }));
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