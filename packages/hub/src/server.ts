import Fastify from "fastify";
import { Pool } from "pg";
import { Registry, collectDefaultMetrics } from "prom-client";
import { runner } from "node-pg-migrate";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { parseConfig, type HubConfig } from "./config.js";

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
    const migrationDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../migrations");
    await runner({
      databaseUrl: config.DATABASE_URL,
      direction: "up",
      dir: migrationDirectory,
      migrationsTable: "pgmigrations",
      log: () => undefined,
    });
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
