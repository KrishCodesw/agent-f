import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { AgentEventSchema } from "../packages/shared/src/schemas.js";
import { fixtures } from "../packages/shared/src/fixtures.js";
import { ConnectorClient } from "../packages/connector/src/client.js";
import { Sequencer, type UnsequencedAgentEvent } from "../packages/connector/src/sequencer.js";

const configSchema = z.object({
  url: z.string().url(),
  tokenFile: z.string().min(1),
  agentId: z.string().uuid(),
  outbox: z.string().min(1),
  kind: z.enum(["claude_code", "opencode", "mcp_generic"]).default("opencode"),
  rate: z.coerce.number().positive().max(1000).default(8),
  durationSeconds: z.coerce.number().positive().max(1800).default(300),
});

function parseArgs(args: string[]) {
  const values: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error("Use --url, --token-file, --agent-id, --outbox, and optional --kind, --rate, --duration-seconds");
    }
    values[key.slice(2).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())] = value;
  }
  return configSchema.parse(values);
}

function makeEvent(agentId: string): UnsequencedAgentEvent {
  const fixture = AgentEventSchema.parse(fixtures.agentEvent.valid);
  return {
    schemaVersion: fixture.schemaVersion,
    eventId: randomUUID(),
    agentId,
    sessionId: fixture.sessionId,
    taskId: fixture.taskId,
    type: "agent.status",
    ts: new Date().toISOString(),
    payload: { state: "idle", detail: "M2 load fixture" },
  };
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  const token = (await readFile(config.tokenFile, "utf8")).trim();
  if (!token) throw new Error("Connector token file is empty");

  const sequencer = new Sequencer(config.agentId, config.outbox);
  await sequencer.initialize();
  const connector = new ConnectorClient({
    url: config.url,
    token,
    connectorVersion: "m2-load-emitter",
    kind: config.kind,
    capabilities: ["load-emitter"],
    sequencer,
  });
  const shutdown = new AbortController();
  const onSignal = (): void => shutdown.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  let removeAbortListener: (() => void) | undefined;

  try {
    const startupAborted = new Promise<boolean>((resolve) => {
      const onAbort = (): void => resolve(false);
      shutdown.signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => shutdown.signal.removeEventListener("abort", onAbort);
    });
    const connected = await Promise.race([
      connector.start().then(
        () => true,
        (error: unknown) => {
          if (shutdown.signal.aborted) return false;
          throw error;
        },
      ),
      startupAborted,
    ]);
    if (!connected) return;

    const intervalMs = 1000 / config.rate;
    const eventCount = Math.ceil(config.rate * config.durationSeconds);
    const startedAt = Date.now();
    let emitted = 0;
    for (let index = 0; index < eventCount && !shutdown.signal.aborted; index += 1) {
      const targetAt = startedAt + index * intervalMs;
      const waitMs = targetAt - Date.now();
      if (waitMs > 0) {
        try {
          await delay(waitMs, undefined, { signal: shutdown.signal });
        } catch (error) {
          if (shutdown.signal.aborted) break;
          throw error;
        }
      }
      if (shutdown.signal.aborted) break;
      await sequencer.append([makeEvent(config.agentId)]);
      emitted += 1;
    }
    console.log(`Emitted ${emitted} fixture events at ${config.rate} events/s.`);
  } finally {
    removeAbortListener?.();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await connector.stop();
    await sequencer.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});