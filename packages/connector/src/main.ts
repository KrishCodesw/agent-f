import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { load as loadYaml } from "js-yaml";
import { ClaudeCodeAdapter } from "../../shared/src/claude-code-adapter.js";
import { OpenCodeAdapter } from "../../shared/src/opencode-adapter.js";
import type { AgentAdapter } from "../../shared/src/agent-adapter.js";
import { ConnectorClient } from "./client.js";
import { Sequencer } from "./sequencer.js";

const CONNECTOR_VERSION = "0.1.0";

interface AgentConfig {
  hubUrl: string;
  tokenFile: string;
  agentName: string;
  // agentId is required: the connector must use the agent's registered id
  // (bound to the connector token), never an invented identity (spec 10.4, finding 3).
  agentId: string;
  kind: string;
  workspace: string;
  model: string;
  outbox: string;
}

// Deterministic uuid v5 from a name. Kept for callers/tests; not used to
// invent an agent identity.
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
  return loadYaml(text) as unknown as AgentConfig;
}

interface RunningAgent {
  config: AgentConfig;
  // Path of the config file this agent was loaded from. Used to decide on
  // reload whether the agent was actually removed or its file merely failed
  // to parse (finding 6).
  configPath: string;
  adapter: AgentAdapter;
  sequencer: Sequencer;
  client: ConnectorClient;
  stop(): Promise<void>;
}

async function createRunningAgent(config: AgentConfig): Promise<RunningAgent> {
  if (!config.agentId) {
    throw new Error(`agent ${config.agentName}: agentId is required in agent config`);
  }
  const agentId = config.agentId;
  const token = (await readFile(config.tokenFile, "utf8")).trim();
  const sessionIdFile = `${config.outbox}.session`;
  const adapter: AgentAdapter =
    config.kind === "opencode"
      ? new OpenCodeAdapter(agentId, { workspace: config.workspace, model: config.model })
      : new ClaudeCodeAdapter(agentId, {
          workspace: config.workspace,
          model: config.model,
          sessionIdFile,
        });
  const sequencer = new Sequencer(agentId, config.outbox);
  const client = new ConnectorClient({
    url: config.hubUrl,
    token,
    connectorVersion: CONNECTOR_VERSION,
    kind: config.kind,
    capabilities: ["filesystem", "bash", "mcp"],
    sequencer,
    onPolicies: (policies) => adapter.setPolicies(policies),
  });

  adapter.onApprovalRequest((request, taskId) => client.requestApproval({ ...request, taskId: taskId ?? null }));

  adapter.onEvent((event) => {
    void sequencer.append([event]).catch(() => {
      // Append failures (e.g. oversized payload) must not crash the adapter;
      // the mapper truncates large payloads beforehand (finding 7).
    });
  });

  client.onCommand(async (command) => {
    let ok = true;
    try {
      if (command.type === "start_task") {
        // startTask() returns as soon as the task is started; the SDK
        // response is read in the background, so the hub is acknowledged
        // promptly instead of waiting for the whole task (finding 2).
        await adapter.startTask(command.payload.taskId as string, command.payload.prompt as string);
      } else if (command.type === "send_message") {
        await adapter.sendMessage(command.payload.text as string);
      } else if (command.type === "interrupt") {
        await adapter.interrupt(command.payload.taskId as string);
      } else if (command.type === "approval_decision") {
        await adapter.decide(
          command.payload.approvalId as string,
          command.payload.decision as "approved" | "denied",
          typeof command.payload.decidedBy === "string" ? command.payload.decidedBy : null,
        );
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
    configPath: "", // set by the caller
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
  private readonly singleConfigPath: string;
  private readonly running = new Map<string, RunningAgent>();
  private reloading = false;
  private pollTimer: NodeJS.Timeout | undefined;

  constructor(args: { agentsDir?: string; config?: string }) {
    if (args.config) {
      this.singleConfig = loadConfig(args.config);
      this.singleConfigPath = args.config;
      this.agentsDir = "";
    } else {
      this.singleConfig = undefined;
      this.singleConfigPath = "";
      this.agentsDir = args.agentsDir ?? "/etc/agent-hub/agents.d";
    }
  }

  async start(): Promise<void> {
    if (this.singleConfig) {
      const config = await this.singleConfig;
      await this.addAgent(config, this.singleConfigPath);
      return;
    }
    await this.reloadAgents();
    process.on("SIGHUP", () => {
      void this.reloadAgents();
    });
    // Local hubs write config files on demand; poll so new agents start and
    // removed agents stop without an external reload signal.
    this.pollTimer = setInterval(() => {
      void this.reloadAgents();
    }, 2000);
    return new Promise(() => {});
  }

  private configEqual(a: AgentConfig, b: AgentConfig): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  private async addAgent(config: AgentConfig, configPath: string): Promise<void> {
    const key = config.agentName;
    const existing = this.running.get(key);
    if (existing) {
      // Reload keeps old settings unless the config actually changed (finding 8).
      if (this.configEqual(existing.config, config)) return;
      await existing.stop().catch(() => undefined);
      this.running.delete(key);
    }
    try {
      const agent = await createRunningAgent(config);
      await agent.sequencer.initialize();
      await agent.adapter.start();
      // Start the hub connection independently; do not await it. An unreachable
      // hub must not block other agents from starting (finding 5).
      void agent.client.start().catch(() => undefined);
      this.running.set(key, { ...agent, configPath });
    } catch {
      // agent fails to start; stays offline, retried on next reload
    }
  }

  private async reloadAgents(): Promise<void> {
    if (this.reloading) return;
    this.reloading = true;
    try {
      const desired = new Map<string, { config: AgentConfig; configPath: string }>();
      const files = await readdir(this.agentsDir).catch(() => [] as string[]);
      const presentFiles = new Set(files.map((file) => join(this.agentsDir, file)));
      for (const file of files) {
        if (!file.endsWith(".yaml") && !file.endsWith(".yml")) continue;
        const path = join(this.agentsDir, file);
        let config: AgentConfig;
        try {
          config = await loadConfig(path);
        } catch {
          // File exists but cannot be parsed: keep the last working agent
          // instead of treating it as removed (finding 6).
          continue;
        }
        if (!config.agentId) {
          // agentId is required; do not invent an identity from the name
          // (finding 3).
          continue;
        }
        desired.set(config.agentName, { config, configPath: path });
      }
      // Start new agents and replace changed ones (findings 2, 5, 8).
      for (const [, { config, configPath }] of desired) {
        await this.addAgent(config, configPath);
      }
      // Only remove agents whose config file was actually removed. An
      // unparseable file keeps its last working agent running (finding 6).
      for (const [key, agent] of this.running) {
        if (!desired.has(key) && !presentFiles.has(agent.configPath)) {
          await agent.stop().catch(() => undefined);
          this.running.delete(key);
        }
      }
    } finally {
      this.reloading = false;
    }
  }

  async stop(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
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
