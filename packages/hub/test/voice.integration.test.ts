import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import WebSocket from "ws";
import { generateSync } from "otplib";
import type { AddressInfo } from "node:net";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import { encryptTotpSecret, hashPassword, makeTotpSecret, SESSION_COOKIE } from "../src/auth.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;
const config = databaseUrl ? parseConfig({
  NODE_ENV: "test",
  HUB_HOST: "localhost",
  PORT: "0",
  METRICS_PORT: "0",
  DATABASE_URL: databaseUrl,
  SESSION_SECRET: "test-session-secret-32-bytes-long!!",
  TOTP_ENC_KEY: "test-totp-encryption-key-32-bytes!!",
  INTERNAL_TOKEN: "test-internal-token",
  LIVEKIT_API_KEY: "test-livekit-key",
  LIVEKIT_API_SECRET: "test-livekit-secret",
}) : undefined;
const describeWithDatabase = describe.skipIf(!databaseUrl || !pool || !config);

function addressOf(hub: Awaited<ReturnType<typeof createHub>>): string {
  const address = hub.server.server.address();
  if (!address || typeof address === "string") throw new Error("Hub did not bind a TCP port");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function login(base: string, email: string, totpSecret: string): Promise<{ cookies: string; csrf: string; operatorId: string }> {
  const response = await fetch(`${base}/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "M9VoicePass1!", code: generateSync({ secret: totpSecret }) }),
  });
  if (!response.ok) throw new Error(`login failed: ${response.status}`);
  const result = await response.json() as { operator: { id: string }; csrfToken: string };
  const headers = response.headers as { getSetCookie?: () => string[] };
  return {
    cookies: (headers.getSetCookie?.() ?? []).filter((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`) || cookie.startsWith(`${SESSION_COOKIE}.sig=`)).map((cookie) => cookie.split(";")[0]).join("; "),
    csrf: result.csrfToken,
    operatorId: result.operator.id,
  };
}

describeWithDatabase("M9 voice integration", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";
  let agentId = "";
  let roomName = "";
  let operator: { cookies: string; csrf: string; operatorId: string };
  const createdEmails: string[] = [];
  const createdAgentIds: string[] = [];

  beforeAll(async () => {
    if (!pool || !config) throw new Error("TEST_DATABASE_URL is required");
    hub = createHub(config);
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);
    agentId = randomUUID();
    createdAgentIds.push(agentId);
    await pool!.query("INSERT INTO agents (id, name, kind, lane, host_label, state) VALUES ($1, $2, 'opencode', 'A', 'm9-test', 'idle')", [agentId, `m9-agent-${agentId}`]);

    const id = randomUUID();
    const email = `m9-operator-${id}@example.com`;
    createdEmails.push(email);
    const totpSecret = makeTotpSecret();
    await pool!.query("INSERT INTO operators (id, email, password_hash, totp_secret_enc, role) VALUES ($1, $2, $3, $4, 'operator')", [id, email, await hashPassword("M9VoicePass1!"), await encryptTotpSecret(totpSecret)]);
    operator = await login(base, email, totpSecret);
  });

  afterAll(async () => {
    await hub?.stop();
    if (pool) {
      for (const id of createdAgentIds) await pool!.query("DELETE FROM agents WHERE id = $1", [id]);
      if (createdEmails.length) await pool!.query("DELETE FROM operators WHERE email = ANY($1)", [createdEmails]);
      await pool!.end();
    }
  });

  const voiceHeaders = () => ({
    "Content-Type": "application/json",
    "X-CSRF-Token": operator.csrf,
    Cookie: operator.cookies,
  });

  it("mints a voice token for an idle agent", async () => {
    const response = await fetch(`${base}/v1/voice/token`, {
      method: "POST",
      headers: voiceHeaders(),
      body: JSON.stringify({ agentId }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { token: string; roomName: string };
    expect(typeof body.token).toBe("string");
    expect(body.roomName.startsWith("voice-")).toBe(true);
    roomName = body.roomName;
    const row = await pool!.query("SELECT ended_at FROM voice_sessions WHERE room_name = $1", [body.roomName]);
    expect(row.rows[0]?.ended_at).toBeNull();
  });

  it("rejects a second call for the same operator", async () => {
    const response = await fetch(`${base}/v1/voice/token`, {
      method: "POST",
      headers: voiceHeaders(),
      body: JSON.stringify({ agentId }),
    });
    expect(response.status).toBe(409);
  });

  it("ends the active session through the internal endpoint", async () => {
    const unauthorized = await fetch(`${base}/internal/voice/sessions/end`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
      body: JSON.stringify({ room: roomName }),
    });
    expect(unauthorized.status).toBe(401);
    const response = await fetch(`${base}/internal/voice/sessions/end`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-internal-token" },
      body: JSON.stringify({ room: roomName }),
    });
    expect(response.status).toBe(200);
    const row = await pool!.query("SELECT ended_at FROM voice_sessions WHERE room_name = $1", [roomName]);
    expect(row.rows[0]?.ended_at).not.toBeNull();
  });

  it("rejects a voice token for a disabled agent", async () => {
    const disabledId = randomUUID();
    createdAgentIds.push(disabledId);
    await pool!.query("INSERT INTO agents (id, name, kind, lane, host_label, state, disabled_at) VALUES ($1, $2, 'opencode', 'A', 'm9-disabled', 'idle', now())", [disabledId, `m9-disabled-${disabledId}`]);
    const response = await fetch(`${base}/v1/voice/token`, {
      method: "POST",
      headers: voiceHeaders(),
      body: JSON.stringify({ agentId: disabledId }),
    });
    expect(response.status).toBe(409);
  });

  it("rejects a voice token for an offline agent", async () => {
    const offlineId = randomUUID();
    createdAgentIds.push(offlineId);
    await pool!.query("INSERT INTO agents (id, name, kind, lane, host_label, state) VALUES ($1, $2, 'opencode', 'A', 'm9-offline', 'offline')", [offlineId, `m9-offline-${offlineId}`]);
    const response = await fetch(`${base}/v1/voice/token`, {
      method: "POST",
      headers: voiceHeaders(),
      body: JSON.stringify({ agentId: offlineId }),
    });
    expect(response.status).toBe(409);
  });

  it("rejects a voice token without authentication", async () => {
    const response = await fetch(`${base}/v1/voice/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId }),
    });
    expect(response.status).toBe(401);
  });

  it("rejects an internal voice message with invalid token", async () => {
    const response = await fetch(`${base}/internal/voice/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
      body: JSON.stringify({ agentId, operatorId: operator.operatorId, text: "hello" }),
    });
    expect(response.status).toBe(401);
  });

  it("streams internal voice events over an authenticated websocket", async () => {
    const wsUrl = `${base.replace(/^http/, "ws")}/internal/voice/events?agentId=${agentId}`;
    const ws = new WebSocket(wsUrl, { headers: { Authorization: "Bearer test-internal-token" } });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
  });
});
