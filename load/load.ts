import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

function parseArgs(args: string[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!key?.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error("Use --url, --sessions, --rate, --duration-seconds, --token-file, --outbox");
    }
    values[key.slice(2).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())] = value;
  }
  return values;
}

async function runSession(index: number, config: Record<string, string>): Promise<void> {
  const agentId = config[`agentId${index}`] ?? randomUUID();
  const tokenFile = config[`tokenFile${index}`] ?? config.tokenFile;
  const outbox = config[`outbox${index}`] ?? config.outbox ?? `/tmp/agenthub-load-${index}.outbox.jsonl`;
  if (!tokenFile) throw new Error(`--token-file${index} or --token-file is required`);
  return new Promise((resolve, reject) => {
    const proc = execFile(
      "corepack",
      [
        "pnpm",
        "--filter",
        "@agent-hub/hub",
        "exec",
        "tsx",
        "../../load/emit.ts",
        "--url",
        config.url,
        "--token-file",
        tokenFile,
        "--agent-id",
        agentId,
        "--outbox",
        outbox,
        "--kind",
        config.kind ?? "opencode",
        "--rate",
        config.rate ?? "8",
        "--duration-seconds",
        config.durationSeconds ?? "1800",
      ],
      { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    proc.stdout?.on("data", (chunk) => { output += chunk.toString(); });
    proc.stderr?.on("data", (chunk) => { output += chunk.toString(); });
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`session ${index} (agent ${agentId}) exited ${code}: ${output}`));
    });
  });
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  const sessions = Number(config.sessions ?? 20);
  const rate = Number(config.rate ?? 8);
  const durationSeconds = Number(config.durationSeconds ?? 1800);
  if (!config.url) throw new Error("--url is required");
  console.log(`Load test: ${sessions} sessions at ${rate} events/s for ${durationSeconds}s`);
  await Promise.all(Array.from({ length: sessions }, (_, i) => runSession(i, config)));
  console.log(`Load test complete: ${sessions} sessions finished`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
