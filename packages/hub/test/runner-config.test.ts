import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { removeRunnerConfig, setRunnerEnabled, writeRunnerConfig } from "../src/runner-config.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function runnerConfig(dir: string) {
  return parseConfig({
    NODE_ENV: "test",
    HUB_HOST: "localhost",
    DATABASE_URL: "postgres://user:pass@127.0.0.1:5432/db",
    SESSION_SECRET: "secret",
    TOTP_ENC_KEY: "key",
    INTERNAL_TOKEN: "internal",
    LIVEKIT_API_KEY: "lk",
    LIVEKIT_API_SECRET: "lks",
    RUNNER_DIR: join(dir, "agents.d"),
    RUNNER_WORKSPACE_ROOT: join(dir, "workspaces"),
    RUNNER_STATE_DIR: join(dir, "state"),
  });
}

describe("runner config files", () => {
  it("writes a connector YAML, token file and workspace", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ah-runner-"));
    tempDirs.push(dir);
    const config = runnerConfig(dir);
    const agent = { id: "11111111-1111-4111-8111-111111111111", name: "My Agent!", kind: "opencode" };
    await writeRunnerConfig(config, agent, "ahc_testtoken");

    const yamlPath = join(config.RUNNER_DIR!, `${agent.id}.yaml`);
    const tokenPath = join(config.RUNNER_DIR!, `${agent.id}.token`);
    const yaml = await readFile(yamlPath, "utf8");
    expect(yaml).toContain(`agentId: "${agent.id}"`);
    expect(yaml).toContain('kind: "opencode"');
    expect(yaml).toContain('model: "opencode/deepseek-v4.1-flash-free"');
    expect(yaml).toContain(`tokenFile: ${JSON.stringify(tokenPath)}`);
    expect(yaml).toContain(`workspace: ${JSON.stringify(join(dir, "workspaces", `my-agent-${agent.id.slice(0, 8)}`))}`);
    expect(yaml).toContain(`outbox: ${JSON.stringify(join(dir, "state", `${agent.id}.outbox.jsonl`).replaceAll("\\", "/"))}`);
    expect((await readFile(tokenPath, "utf8")).trim()).toBe("ahc_testtoken");
    expect((await stat(join(dir, "workspaces", `my-agent-${agent.id.slice(0, 8)}`))).isDirectory()).toBe(true);
  });

  it("pauses and resumes the YAML for a disabled agent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ah-runner-"));
    tempDirs.push(dir);
    const config = runnerConfig(dir);
    const agent = { id: "22222222-2222-4222-8222-222222222222", name: "Paused", kind: "claude_code" };
    await writeRunnerConfig(config, agent, "ahc_token");
    const yamlPath = join(config.RUNNER_DIR!, `${agent.id}.yaml`);
    const disabledPath = `${yamlPath}.disabled`;

    await setRunnerEnabled(config, agent.id, false);
    await expect(stat(yamlPath)).rejects.toThrow();
    expect((await stat(disabledPath)).isFile()).toBe(true);

    await setRunnerEnabled(config, agent.id, true);
    expect((await stat(yamlPath)).isFile()).toBe(true);
    await expect(stat(disabledPath)).rejects.toThrow();
  });

  it("removes the config and token when an agent is deleted", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ah-runner-"));
    tempDirs.push(dir);
    const config = runnerConfig(dir);
    const agent = { id: "33333333-3333-4333-8333-333333333333", name: "Gone", kind: "opencode" };
    await writeRunnerConfig(config, agent, "ahc_token");
    await setRunnerEnabled(config, agent.id, false);
    await removeRunnerConfig(config, agent.id);
    await expect(stat(join(config.RUNNER_DIR!, `${agent.id}.yaml.disabled`))).rejects.toThrow();
    await expect(stat(join(config.RUNNER_DIR!, `${agent.id}.token`))).rejects.toThrow();
  });
});
