import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import yaml from "js-yaml";
import { ClaudeCodeAdapter } from "../../shared/src/claude-code-adapter.js";
import type { AgentAdapter } from "../../shared/src/agent-adapter.js";
import { ConnectorClient } from "./client.js";
import { Sequencer } from "./sequencer.js";

const CONNECTOR_VERSION = "0.1.0";

interface AgentConfig {
  hubUrl: string;
  tokenFile: string;
  agentName: string;
  kind: string;
  workspace: string;
  model: string;
  outbox: string;
  agentId?: string;
}

function nameToUUID(name: string): string {
  const digest = createHash("sha256").update(name).digest();
  const bytes = digest.subarray(0, 16);
  const b6 = bytes[6] ?? 0;
  const b8 = bytes[8] ?? 0;
  bytes[6] = (b6 & 0x0f) | 0x50; // version 5
  bytes[8] = (b8 & 0x3f) | 0x80; // RFC 4122 variant
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

async function loadConfig(path: string): Promise<AgentConfig> {
  const text = await readFile(path, "utf8");
  return yaml.load(text) as unknown as AgentConfig;
}

interface RunningAgent {
  config: AgentConfig;
  adapter: AgentAdapter;
  sequencer: Sequencer;
  client: ConnectorClient;
  stop(): Promise<void>;
}

async function createRunningAgent(config: AgentConfig): Promise<RunningAgent> {
  const agentId = config.agentId ?? nameToUUID(config.agentName);
  const token = (await readFile(config.tokenFile, "utf8")).trim();
  const adapter = new ClaudeCodeAdapter(agentId, {
    workspace: config.workspace,
    model: config.model,
  });
  const sequencer = new Sequencer(agentId, config.outbox);
  const client = new ConnectorClient({
    url: config.hubUrl,
    token,
    connectorVersion: CONNECTOR_VERSION,
    kind: config.kind,
    capabilities: ["filesystem", "bash", "mcp"],
    sequencer,
  });

  adapter.onEvent((event) => {
    void sequencer.append([event]);
  });

  client.onCommand(async (command) => {
    let ok = true;
    try {
      if (command.type === "start_task") {
        await adapter.startTask(command.payload.taskId as string, command.payload.prompt as string);
      } else if (command.type === "send_message") {
        await adapter.sendMessage(command.payload.text as string);
      } else if (command.type === "interrupt") {
        await adapter.interrupt(command.payload.taskId as string);
      } else if (command.type === "approval_decision") {
        await adapter.decide(command.payload.approvalId as string, command.payload.decision as "approved" | "denied");
      } else if (command.type === "stop_session") {
        await adapter.stop();
      }
    } catch {
      ok = false;
    }
    client.sendResult(command.commandId, ok ? "accepted" : "rejected");
  });

  return {
    config,
    adapter,
    sequencer,
    client,
    async stop() {
      await client.stop();
      await sequencer.close();
      await adapter.stop();
    },
  };
}

export class Runner {
  private readonly agentsDir: string;
  private readonly singleConfig: Promise<AgentConfig> | undefined;
  private readonly running = new Map<string, RunningAgent>();
  private reloading = false;

  constructor(args: { agentsDir?: string; config?: string }) {
    if (args.config) {
      this.singleConfig = loadConfig(args.config);
      this.agentsDir = "";
    } else {
      this.singleConfig = undefined;
      this.agentsDir = args.agentsDir ?? "/etc/agent-hub/agents.d";
    }
  }

  async start(): Promise<void> {
    if (this.singleConfig) {
      const config = await this.singleConfig;
      await this.addAgent(config);
      return;
    }
    await this.reloadAgents();
    process.on("SIGHUP", () => {
      void this.reloadAgents();
    });
    return new Promise(() => {});
  }

  private async addAgent(config: AgentConfig): Promise<void> {
    const key = config.agentName;
    if (this.running.has(key)) return;
    try {
      const agent = await createRunningAgent(config);
      await agent.client.start();
      await agent.sequencer.initialize();
      await agent.adapter.start();
      this.running.set(key, agent);
    } catch {
      // agent fails to start; stays offline, retried on next reload
    }
  }

  private async reloadAgents(): Promise<void> {
    if (this.reloading) return;
    this.reloading = true;
    try {
      const desired = new Set<string>();
      const files = await readdir(this.agentsDir).catch(() => [] as string[]);
      for (const file of files) {
        if (!file.endsWith(".yaml") && !file.endsWith(".yml")) continue;
        const path = join(this.agentsDir, file);
        let config: AgentConfig;
        try {
          config = await loadConfig(path);
        } catch {
          continue;
        }
        const key = config.agentName;
        desired.add(key);
        await this.addAgent(config);
      }
      for (const [key, agent] of this.running) {
        if (!desired.has(key)) {
          await agent.stop().catch(() => undefined);
          this.running.delete(key);
        }
      }
    } finally {
      this.reloading = false;
    }
  }

  async stop(): Promise<void> {
    for (const agent of this.running.values()) {
      await agent.stop().catch(() => undefined);
    }
    this.running.clear();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let agentsDir: string | undefined;
  let config: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--config" && args[i + 1] !== undefined) {
      config = args[i + 1];
      i += 1;
    } else if (args[i] === "--agents-dir" && args[i + 1] !== undefined) {
      agentsDir = args[i + 1];
      i += 1;
    }
  }
  const runnerArgs: { agentsDir?: string; config?: string } = {};
  if (agentsDir !== undefined) runnerArgs.agentsDir = agentsDir;
  if (config !== undefined) runnerArgs.config = config;
  const runner = new Runner(runnerArgs);
  process.once("SIGTERM", () => void runner.stop());
  process.once("SIGINT", () => void runner.stop());
  await runner.start();
}

if (process.argv[1]?.endsWith("main.ts") || process.argv[1]?.endsWith("main.js")) {
  void main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

export { loadConfig, nameToUUID };
