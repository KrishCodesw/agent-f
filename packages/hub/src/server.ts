import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { Client, Pool } from "pg";
import { Registry, collectDefaultMetrics } from "prom-client";
import { runner } from "node-pg-migrate";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { parseConfig, type HubConfig } from "./config.js";
import { registerRoutes } from "./routes.js";
import { SessionStore, LockoutStore } from "./auth.js";

interface ListenOptions {
  host?: string;
  port?: number;
  metricsPort?: number;
}

export function createHub(config: HubConfig) {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    connectionTimeoutMillis: 1000,
    query_timeout: 1000,
  });
  const server = Fastify({
    logger: {
      redact: {
        paths: ["authorization", "cookie", "token", "password", "apiKey", "ANTHROPIC_API_KEY"],
        censor: "[REDACTED]",
      },
    },
  });
  const metricsServer = Fastify({ logger: false });
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  const sessionStore = new SessionStore();
  const lockoutStore = new LockoutStore();
  server.register(
    (instance) => {
      registerRoutes(instance, pool, sessionStore, lockoutStore);
    },
    { prefix: "/v1" },
  );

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
    await Promise.allSettled([server.close(), metricsServer.close(), pool.end()]);
  }

  return { server, metricsServer, pool, start, stop };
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
