import Fastify from "fastify";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import WebSocket from "ws";
import { Client, Pool } from "pg";
import { Registry, collectDefaultMetrics } from "prom-client";
import { runner } from "node-pg-migrate";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { parseConfig, type HubConfig } from "./config.js";
import { registerRoutes, registerVoiceInternalRoutes, registerAlertsInternalRoutes } from "./routes.js";
import { SessionStore, LockoutStore, hashPassword, encryptTotpSecret, makeTotpSecret } from "./auth.js";
import { createEventMetrics, EventPipeline } from "./event-pipeline.js";
import { DashboardBroadcaster } from "./dashboard.js";
import { AlertsManager } from "./alerts.js";
import { PresenceTracker } from "./presence.js";
import { startApprovalExpiry, startAuditRetention, startCredentialExpiry, startEventRetention } from "./jobs.js";
import { recordApprovalDecisionResult } from "./approval-commands.js";
import { CommandTracker } from "./commands.js";
import { CommandSchema, type Command, type CommandResult } from "../../shared/src/schemas.js";
import { registerMcpGateway } from "./mcp-gateway.js";

interface ListenOptions {
  host?: string;
  port?: number;
  metricsPort?: number;
}

export function createHub(config: HubConfig, options: { logStream?: NodeJS.WritableStream } = {}) {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 1000,
  });
  const server = Fastify({
    logger: {
      redact: {
        paths: ["authorization", "cookie", "token", "password", "apiKey", "ANTHROPIC_API_KEY"],
        censor: "[REDACTED]",
      },
      ...(options.logStream ? { stream: options.logStream } : {}),
    },
  });
  const metricsServer = Fastify({ logger: false });
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const eventMetrics = createEventMetrics(registry);
  const dashboard = new DashboardBroadcaster(pool, eventMetrics);
  const alerts = new AlertsManager();
  const eventPipeline = new EventPipeline(pool, eventMetrics, (event) => dashboard.publish(event));
  const connectorSockets = new Map<string, WebSocket>();
  const credentialsByAgent = new Map<string, string>();
  const commandTracker = new CommandTracker({
    sendCommand: async (agentId: string, command: Command): Promise<void> => {
      const socket = connectorSockets.get(agentId);
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        throw new Error(`connector socket not open for agent ${agentId}`);
      }
      socket.send(JSON.stringify({ t: "command", command: CommandSchema.parse(command) }));
    },
    commandAckSeconds: eventMetrics.commandAckSeconds,
  });
  const presence = new PresenceTracker(
    pool,
    eventMetrics,
    (agentId, reason) => eventPipeline.recordOffline(agentId, reason),
    (error) => server.log.error({ err: error }, "Presence sweep failed"),
  );
  const mcpGateway = registerMcpGateway(server, pool, eventPipeline, presence);

  const sessionStore = new SessionStore();
  const lockoutStore = new LockoutStore();
  server.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  server.register(
    (instance) => {
      registerRoutes(instance, pool, sessionStore, lockoutStore, eventPipeline, dashboard, presence, commandTracker, {
        connectorSockets,
        credentialsByAgent,
        onCommandResult: (agentId: string, result: CommandResult) => {
          commandTracker.handleResult(agentId, result.commandId, result);
          void recordApprovalDecisionResult(pool, agentId, result.commandId, result.status).catch((error: unknown) => {
            server.log.error({ err: error }, "Approval delivery update failed");
          });
        },
      }, config);
    },
    { prefix: "/v1" },
  );
  // Register after @fastify/websocket loads so its onRoute hook marks the
  // /internal/voice/events route as a WebSocket route.
  server.register(async (instance) => {
    registerVoiceInternalRoutes(instance, pool, eventPipeline, commandTracker, config.INTERNAL_TOKEN);
    registerAlertsInternalRoutes(instance, pool, alerts, config.INTERNAL_TOKEN);
  });
  dashboard.subscribeAlerts(alerts);

  server.get("/healthz", async () => ({ status: "ok" }));
  server.get("/readyz", async (_request, reply) => {
    try {
      await pool.query("SELECT 1");
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });
  metricsServer.get("/metrics", async (_request, reply) => {
    reply.header("Content-Type", registry.contentType);
    return registry.metrics();
  });

  async function start(options: ListenOptions = {}): Promise<void> {
    await server.register(cookie, { secret: config.SESSION_SECRET });
    const migrationDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../migrations");
    const migrationLock = new Client({ connectionString: config.DATABASE_URL });
    const migrationLockId = 1095193934;
    await migrationLock.connect();
    try {
      await migrationLock.query("SELECT pg_advisory_lock($1)", [migrationLockId]);
      await runner({
        databaseUrl: config.DATABASE_URL,
        direction: "up",
        dir: migrationDirectory,
        migrationsTable: "pgmigrations",
        log: () => undefined,
      });
      if (config.AUTH_MODE === "local") {
        const email = config.LOCAL_ADMIN_EMAIL;
        const password = config.LOCAL_ADMIN_PASSWORD;
        if (!email || !password) throw new Error("Local mode requires LOCAL_ADMIN_EMAIL and LOCAL_ADMIN_PASSWORD");
        const passwordHash = await hashPassword(password);
        // TOTP is not checked in local mode. Store a random encrypted secret so
        // the column stays non-null and no usable secret is known to anyone.
        const totpEnc = await encryptTotpSecret(makeTotpSecret());
        await pool.query(
          `INSERT INTO operators (id, email, password_hash, totp_secret_enc, role)
           VALUES (gen_random_uuid(), $1, $2, $3, 'admin')
           ON CONFLICT (email) DO UPDATE
           SET password_hash = EXCLUDED.password_hash,
               totp_secret_enc = EXCLUDED.totp_secret_enc,
               role = 'admin',
               disabled_at = NULL`,
          [email, passwordHash, totpEnc],
        );
        server.log.info({ email }, "Local admin account ready");
      }
      await eventPipeline.refreshAgentGauge();
      presence.start();
      stopRetention = startEventRetention(pool);
      stopApprovals = await startApprovalExpiry(pool, connectorSockets, eventPipeline);
      stopAuditRetention = startAuditRetention(pool);
      stopCredentialExpiry = startCredentialExpiry(pool, connectorSockets, credentialsByAgent);
    } finally {
      try {
        await migrationLock.query("SELECT pg_advisory_unlock($1)", [migrationLockId]);
      } finally {
        await migrationLock.end();
      }
    }
    try {
      await server.listen({ host: options.host ?? "0.0.0.0", port: options.port ?? config.PORT });
      await metricsServer.listen({
        host: options.host ?? "0.0.0.0",
        port: options.metricsPort ?? config.METRICS_PORT,
      });
    } catch (error: unknown) {
      await stop();
      throw error;
    }
  }

  async function stop(): Promise<void> {
    presence.stop();
    await mcpGateway.stop();
    stopRetention?.();
    stopApprovals?.();
    stopAuditRetention?.();
    stopCredentialExpiry?.();
    dashboard.closeAll();
    await Promise.allSettled([server.close(), metricsServer.close(), pool.end()]);
  }

  let stopRetention: (() => void) | undefined;
  let stopApprovals: (() => void) | undefined;
  let stopAuditRetention: (() => void) | undefined;
  let stopCredentialExpiry: (() => void) | undefined;
  return { server, metricsServer, pool, eventPipeline, presence, start, stop };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hub = createHub(parseConfig(process.env));
  process.once("SIGINT", () => void hub.stop());
  process.once("SIGTERM", () => void hub.stop());
  hub.start().catch(async (error: unknown) => {
    hub.server.log.error({ err: error }, "Hub startup failed");
    await hub.stop();
    process.exitCode = 1;
  });
}
