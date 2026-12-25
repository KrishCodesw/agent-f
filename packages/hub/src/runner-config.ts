import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HubConfig } from "./config.js";

export interface RunnerAgent {
  id: string;
  name: string;
  kind: string;
  workspacePath?: string | null;
}

function slugify(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return slug || "agent";
}

export function runnerEnabled(config: HubConfig): boolean {
  return Boolean(config.RUNNER_DIR);
}

function runnerPaths(config: HubConfig, agentId: string): { yaml: string; disabled: string; token: string } {
  if (!config.RUNNER_DIR) throw new Error("RUNNER_DIR is not set");
  return {
    yaml: join(config.RUNNER_DIR, `${agentId}.yaml`),
    disabled: join(config.RUNNER_DIR, `${agentId}.yaml.disabled`),
    token: join(config.RUNNER_DIR, `${agentId}.token`),
  };
}

async function writeSecret(path: string, content: string): Promise<void> {
  await writeFile(path, content, { encoding: "utf8", mode: 0o600 });
  try {
    await chmod(path, 0o600);
  } catch {
    // Windows test runs have no POSIX mode bits.
  }
}

export function renderRunnerYaml(config: HubConfig, agent: RunnerAgent, workspace: string, tokenFile: string): string {
  const name = `${slugify(agent.name)}-${agent.id.slice(0, 8)}`;
  const model = agent.kind === "claude_code" ? "claude-sonnet-4-5" : "opencode/deepseek-v4.1-flash-free";
  const outbox = join(config.RUNNER_STATE_DIR, `${agent.id}.outbox.jsonl`).replaceAll("\\", "/");
  const lines = [
    `agentName: ${JSON.stringify(name)}`,
    `agentId: ${JSON.stringify(agent.id)}`,
    `kind: ${JSON.stringify(agent.kind)}`,
    `hubUrl: ${JSON.stringify(config.RUNNER_HUB_URL)}`,
    `tokenFile: ${JSON.stringify(tokenFile)}`,
    `workspace: ${JSON.stringify(workspace)}`,
    `model: ${JSON.stringify(model)}`,
    `outbox: ${JSON.stringify(outbox)}`,
    "",
  ];
  return lines.join("\n");
}

export async function writeRunnerConfig(config: HubConfig, agent: RunnerAgent, token: string): Promise<void> {
  if (!config.RUNNER_DIR) return;
  await mkdir(config.RUNNER_DIR, { recursive: true, mode: 0o700 });
  const paths = runnerPaths(config, agent.id);
  const slug = `${slugify(agent.name)}-${agent.id.slice(0, 8)}`;
  const workspace = agent.workspacePath && agent.workspacePath.trim() !== ""
    ? agent.workspacePath
    : join(config.RUNNER_WORKSPACE_ROOT, slug);
  await mkdir(workspace, { recursive: true });
  await writeSecret(paths.token, `${token}\n`);
  await writeFile(paths.yaml, renderRunnerYaml(config, agent, workspace, paths.token), "utf8");
  await rm(paths.disabled, { force: true });
}

export async function setRunnerEnabled(config: HubConfig, agentId: string, enabled: boolean): Promise<void> {
  if (!config.RUNNER_DIR) return;
  const paths = runnerPaths(config, agentId);
  if (enabled) {
    try {
      await rename(paths.disabled, paths.yaml);
    } catch {
      // No paused config exists; nothing to resume.
    }
  } else {
    try {
      await rename(paths.yaml, paths.disabled);
    } catch {
      // No active config exists; nothing to pause.
    }
  }
}

export async function removeRunnerConfig(config: HubConfig, agentId: string): Promise<void> {
  if (!config.RUNNER_DIR) return;
  const paths = runnerPaths(config, agentId);
  await Promise.all([
    rm(paths.yaml, { force: true }),
    rm(paths.disabled, { force: true }),
    rm(paths.token, { force: true }),
  ]);
}
