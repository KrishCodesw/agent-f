#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { renderCaddyfile, renderCompose, renderLivekitConfig } from "./templates.js";

export const DEFAULT_IMAGE_PREFIX = "ghcr.io/krishthecodesw/agent-hub";
export const DEFAULT_PORT = 8080;

export function parseEnvFile(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) env[key] = value;
  }
  return env;
}

export function renderEnvFile(env: Record<string, string>): string {
  return Object.keys(env)
    .sort()
    .map((key) => `${key}=${env[key] ?? ""}`)
    .join("\n") + "\n";
}

export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function makePassword(): string {
  return randomSecret(18);
}

function envFilePath(home: string): string {
  return join(home, ".env");
}

export async function loadEnv(home: string): Promise<Record<string, string> | null> {
  try {
    return parseEnvFile(await readFile(envFilePath(home), "utf8"));
  } catch {
    return null;
  }
}

async function writeSecureFile(path: string, content: string): Promise<void> {
  await writeFile(path, content, { encoding: "utf8", mode: 0o600 });
  try {
    await chmod(path, 0o600);
  } catch {
    // Windows has no POSIX mode bits. The file still stays in the user profile.
  }
}

export function ensureEnvValues(existing: Record<string, string>, options: { email?: string; port?: number; version: string }): Record<string, string> {
  const env: Record<string, string> = { ...existing };
  const fill = (key: string, value: string): void => {
    if (!env[key]) env[key] = value;
  };
  fill("POSTGRES_USER", "agenthub");
  fill("POSTGRES_DB", "agenthub");
  fill("POSTGRES_PASSWORD", randomSecret(24).replace(/[^A-Za-z0-9]/g, ""));
  fill("SESSION_SECRET", randomSecret(32));
  fill("TOTP_ENC_KEY", randomSecret(32));
  fill("INTERNAL_TOKEN", randomSecret(32));
  fill("LIVEKIT_API_KEY", `AH${randomBytes(6).toString("hex")}`);
  fill("LIVEKIT_API_SECRET", randomSecret(32));
  fill("LOCAL_ADMIN_EMAIL", options.email ?? "admin@agenthub.local");
  fill("LOCAL_ADMIN_PASSWORD", makePassword());
  fill("HUB_PORT", String(options.port ?? DEFAULT_PORT));
  if (options.port !== undefined) env.HUB_PORT = String(options.port);
  env.HUB_HOST = "localhost";
  env.AUTH_MODE = "local";
  env.IMAGE_PREFIX = DEFAULT_IMAGE_PREFIX;
  env.IMAGE_TAG = options.version;
  return env;
}

export function isLoopbackHost(host: string): boolean {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host.toLowerCase());
}

function findSourceRoot(start: string): string | null {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, "docker", "node.Dockerfile")) && existsSync(join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function defaultHome(): string {
  return process.env.AGENT_HUB_HOME || join(homedir(), ".agent-hub");
}

async function packageVersion(): Promise<string> {
  try {
    const text = await readFile(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(text) as { version?: string };
    if (parsed.version) return parsed.version;
  } catch {
    // Fall back to the version of the running build.
  }
  return "0.1.0";
}

function ensureDocker(): void {
  const result = spawnSync("docker", ["info"], { stdio: "ignore" });
  if (result.status !== 0) {
    throw new Error("Docker Desktop is required. Install it, start it, and run the command again.");
  }
}

function composeFile(home: string): string {
  return join(home, "compose.yaml");
}

function envFile(home: string): string {
  return envFilePath(home);
}

function runCompose(home: string, args: string[]): number {
  const result = spawnSync("docker", ["compose", "-f", composeFile(home), "--env-file", envFile(home), ...args], {
    cwd: home,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

async function writeTemplates(home: string, buildContext: string | undefined): Promise<void> {
  await writeFile(composeFile(home), renderCompose(buildContext ? { buildContext } : {}), "utf8");
  await writeFile(join(home, "Caddyfile.local"), renderCaddyfile(), "utf8");
  await writeFile(join(home, "livekit.local.yaml"), renderLivekitConfig(), "utf8");
}

async function waitForReady(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const url = `http://127.0.0.1:${port}/readyz`;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return true;
    } catch {
      // The stack is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1000));
  }
  return false;
}

function appUrl(env: Record<string, string>): string {
  return `http://localhost:${env.HUB_PORT ?? String(DEFAULT_PORT)}`;
}

function printCredentials(env: Record<string, string>): void {
  console.log("");
  console.log("Agent Hub is ready.");
  console.log(`  URL:      ${appUrl(env)}`);
  console.log(`  Email:    ${env.LOCAL_ADMIN_EMAIL ?? ""}`);
  console.log(`  Password: ${env.LOCAL_ADMIN_PASSWORD ?? ""}`);
  console.log("");
  console.log("Show these again later with: agent-hub credentials");
  console.log("");
}

function openBrowser(url: string): void {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // Opening a browser is best effort; the URL is printed above.
  }
}

interface StartOptions {
  build: boolean;
  noOpen: boolean;
  email?: string;
  port?: number;
}

async function cmdStart(home: string, options: StartOptions): Promise<void> {
  ensureDocker();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const version = await packageVersion();
  const existing = (await loadEnv(home)) ?? {};
  const env = ensureEnvValues(existing, {
    version,
    ...(options.email !== undefined ? { email: options.email } : {}),
    ...(options.port !== undefined ? { port: options.port } : {}),
  });
  await writeSecureFile(envFile(home), renderEnvFile(env));

  let buildContext: string | undefined;
  if (options.build) {
    const root = findSourceRoot(process.cwd()) ?? findSourceRoot(dirname(fileURLToPath(import.meta.url)));
    if (!root) throw new Error("--build needs a repository checkout with docker/node.Dockerfile");
    buildContext = root.replaceAll("\\", "/");
  }
  await writeTemplates(home, buildContext);

  const args = ["up", "-d"];
  if (options.build) args.push("--build");
  const status = runCompose(home, args);
  if (status !== 0) throw new Error(`docker compose up failed with exit code ${status}`);

  const port = Number(env.HUB_PORT ?? String(DEFAULT_PORT));
  const ready = await waitForReady(port, 240_000);
  if (!ready) {
    throw new Error(`Agent Hub did not become ready at ${appUrl(env)}. See logs: agent-hub logs`);
  }
  printCredentials(env);
  if (!options.noOpen) openBrowser(appUrl(env));
}

async function cmdStop(home: string): Promise<void> {
  ensureDocker();
  const env = await loadEnv(home);
  if (!env) throw new Error("Agent Hub is not initialized. Run: agent-hub start");
  const status = runCompose(home, ["down"]);
  if (status !== 0) process.exitCode = status;
}

async function cmdStatus(home: string): Promise<void> {
  ensureDocker();
  const env = await loadEnv(home);
  if (!env) throw new Error("Agent Hub is not initialized. Run: agent-hub start");
  const status = runCompose(home, ["ps"]);
  if (status === 0) printCredentials(env);
  else process.exitCode = status;
}

async function cmdLogs(home: string, services: string[]): Promise<void> {
  ensureDocker();
  const env = await loadEnv(home);
  if (!env) throw new Error("Agent Hub is not initialized. Run: agent-hub start");
  const status = runCompose(home, ["logs", "-f", ...services]);
  if (status !== 0) process.exitCode = status;
}

async function cmdCredentials(home: string): Promise<void> {
  const env = await loadEnv(home);
  if (!env) throw new Error("Agent Hub is not initialized. Run: agent-hub start");
  printCredentials(env);
}

async function cmdResetPassword(home: string): Promise<void> {
  const env = await loadEnv(home);
  if (!env) throw new Error("Agent Hub is not initialized. Run: agent-hub start");
  env.LOCAL_ADMIN_PASSWORD = makePassword();
  await writeSecureFile(envFile(home), renderEnvFile(env));
  ensureDocker();
  const status = runCompose(home, ["up", "-d", "--force-recreate", "hub"]);
  if (status !== 0) throw new Error(`Unable to restart the hub (exit code ${status})`);
  const port = Number(env.HUB_PORT ?? String(DEFAULT_PORT));
  if (!(await waitForReady(port, 120_000))) {
    throw new Error("Hub did not become ready after the password reset");
  }
  console.log("Password reset. The old password no longer works.");
  printCredentials(env);
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return answer === "yes" || answer === "y";
  } finally {
    rl.close();
  }
}

async function cmdReset(home: string, yes: boolean): Promise<void> {
  const env = await loadEnv(home);
  if (!env) throw new Error("Agent Hub is not initialized. Nothing to reset.");
  if (!yes && !(await confirm("Delete all local Agent Hub data (database, workspaces, credentials)? Type yes to continue: "))) {
    console.log("Cancelled.");
    return;
  }
  ensureDocker();
  runCompose(home, ["down", "--volumes"]);
  await rm(envFile(home), { force: true });
  console.log("Agent Hub data removed. Run `agent-hub start` to create a fresh local account.");
}

async function cmdUpgrade(home: string): Promise<void> {
  ensureDocker();
  const env = await loadEnv(home);
  if (!env) throw new Error("Agent Hub is not initialized. Run: agent-hub start");
  const version = await packageVersion();
  env.IMAGE_TAG = version;
  await writeSecureFile(envFile(home), renderEnvFile(env));
  await writeTemplates(home, undefined);
  const pulled = runCompose(home, ["pull"]);
  if (pulled !== 0) throw new Error(`docker compose pull failed with exit code ${pulled}`);
  const status = runCompose(home, ["up", "-d", "--remove-orphans"]);
  if (status !== 0) throw new Error(`docker compose up failed with exit code ${status}`);
  const port = Number(env.HUB_PORT ?? String(DEFAULT_PORT));
  if (!(await waitForReady(port, 240_000))) throw new Error("Agent Hub did not become ready after upgrade");
  console.log(`Agent Hub upgraded to ${version}.`);
}

async function cmdDoctor(home: string): Promise<void> {
  let ok = true;
  const report = (name: string, pass: boolean, hint: string): void => {
    console.log(`${pass ? "PASS" : "FAIL"} ${name}${pass ? "" : ` - ${hint}`}`);
    if (!pass) ok = false;
  };
  const nodeMajor = Number(process.versions.node.split(".")[0] ?? "0");
  report(`Node.js ${process.versions.node}`, nodeMajor >= 24, "Install Node.js 24");
  const docker = spawnSync("docker", ["info"], { stdio: "ignore" });
  report("Docker engine", docker.status === 0, "Install and start Docker Desktop");
  if (docker.status === 0) {
    const compose = spawnSync("docker", ["compose", "version"], { stdio: "ignore" });
    report("Docker Compose", compose.status === 0, "Update Docker Desktop");
  }
  const env = await loadEnv(home);
  report("Local account", Boolean(env?.LOCAL_ADMIN_EMAIL && env.LOCAL_ADMIN_PASSWORD), "Run agent-hub start");
  report("Data directory", existsSync(home), `Run agent-hub start to create ${home}`);
  if (!ok) process.exitCode = 1;
}

function parseOptions(argv: string[]): { command: string; flags: Map<string, string | true>; positional: string[] } {
  const [command = "help", ...rest] = argv;
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  const valueFlags = new Set(["--email", "--port"]);
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? "";
    if (arg.startsWith("--")) {
      if (valueFlags.has(arg)) {
        const next = rest[i + 1];
        if (next === undefined) throw new Error(`Missing value for ${arg}`);
        flags.set(arg, next);
        i += 1;
      } else {
        flags.set(arg, true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { command, flags, positional };
}

function helpText(): string {
  return `Agent Hub
Usage:
  agent-hub start [--build] [--no-open] [--port 8080] [--email admin@agenthub.local]
  agent-hub stop
  agent-hub status
  agent-hub logs [service...]
  agent-hub credentials
  agent-hub reset-password
  agent-hub upgrade
  agent-hub reset [--yes]
  agent-hub doctor
`;
}

export async function main(argv: string[], home = defaultHome()): Promise<void> {
  const { command, flags, positional } = parseOptions(argv);
  if (command === "start") {
    const portFlag = flags.get("--port");
    const emailFlag = flags.get("--email");
    const options: StartOptions = {
      build: flags.has("--build"),
      noOpen: flags.has("--no-open"),
      ...(typeof emailFlag === "string" ? { email: emailFlag } : {}),
      ...(typeof portFlag === "string" ? { port: Number(portFlag) } : {}),
    };
    if (options.port !== undefined && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) {
      throw new Error("--port must be a number from 1 to 65535");
    }
    await cmdStart(home, options);
    return;
  }
  if (command === "stop") return cmdStop(home);
  if (command === "status") return cmdStatus(home);
  if (command === "logs") return cmdLogs(home, positional);
  if (command === "credentials") return cmdCredentials(home);
  if (command === "reset-password") return cmdResetPassword(home);
  if (command === "upgrade") return cmdUpgrade(home);
  if (command === "reset") return cmdReset(home, flags.has("--yes"));
  if (command === "doctor") return cmdDoctor(home);
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(helpText());
    return;
  }
  throw new Error(`Unknown command: ${command}\n\n${helpText()}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
