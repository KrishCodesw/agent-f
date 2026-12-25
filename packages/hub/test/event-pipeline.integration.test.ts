import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import WebSocket from "ws";
import { generateSync } from "otplib";
import { createHub } from "../src/server.js";
import { parseConfig } from "../src/config.js";
import {
  encryptTotpSecret,
  hashPassword,
  makeTotpSecret,
  SESSION_COOKIE,
} from "../src/auth.js";
import type { AddressInfo } from "node:net";
import type { AgentEvent, ConnectorFrame, DashboardFrame } from "../../shared/src/schemas.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;
const testConfig = databaseUrl
  ? parseConfig({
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
    })
  : undefined;

const describeWithDatabase = describe.skipIf(!databaseUrl || !pool || !testConfig);

function addressOf(hub: Awaited<ReturnType<typeof createHub>>): string {
  const address = hub.server.server.address();
  if (!address || typeof address === "string") throw new Error("Hub did not bind a TCP port");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

function waitForFrame<T extends { t: string }>(
  socket: WebSocket,
  predicate: (frame: T) => boolean,
  timeoutMs = 3_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error("Timed out waiting for WebSocket frame"));
    }, timeoutMs);
    const onMessage = (data: WebSocket.RawData): void => {
      let frame: T;
      try {
        frame = JSON.parse(data.toString()) as T;
      } catch {
        return;
      }
      if (!predicate(frame)) return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(frame);
    };
    socket.on("message", onMessage);
  });
}

function collectFrames<T extends { t: string }>(
  socket: WebSocket,
  predicate: (frame: T) => boolean,
  count: number,
  timeoutMs = 3_000,
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const frames: T[] = [];
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error("Timed out waiting for WebSocket frames"));
    }, timeoutMs);
    const onMessage = (data: WebSocket.RawData): void => {
      let frame: T;
      try {
        frame = JSON.parse(data.toString()) as T;
      } catch {
        return;
      }
      if (!predicate(frame)) return;
      frames.push(frame);
      if (frames.length < count) return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(frames);
    };
    socket.on("message", onMessage);
  });
}

function closeSocket(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    socket.once("close", () => resolve());
    socket.close();
  });
}

describeWithDatabase("M2 event pipeline integration", () => {
  let hub: Awaited<ReturnType<typeof createHub>>;
  let base = "";
  let connectorAgentId = "";
  let replayAgentId = "";
  let connectorToken = "";
  let dashboardCookie = "";
  let operatorEmail = "";
  let operatorId = "";

  beforeAll(async () => {
    if (!pool || !testConfig) throw new Error("TEST_DATABASE_URL is required");
    process.env.TOTP_ENC_KEY = testConfig.TOTP_ENC_KEY;
    process.env.SESSION_SECRET = testConfig.SESSION_SECRET;
    hub = createHub(testConfig);
    await hub.start({ host: "127.0.0.1", port: 0, metricsPort: 0 });
    base = addressOf(hub);

    connectorAgentId = randomUUID();
    replayAgentId = randomUUID();
    await pool.query(
      `INSERT INTO agents (id, name, kind, lane, host_label)
       VALUES ($1, $2, 'opencode', 'A', 'integration'), ($3, $4, 'opencode', 'B', 'integration')`,
      [connectorAgentId, `m2-connector-${connectorAgentId}`, replayAgentId, `m2-replay-${replayAgentId}`],
    );
    connectorToken = `ahc_${randomUUID().replaceAll("-", "")}`;
    const tokenHash = createHash("sha256").update(connectorToken).digest("hex");
    await pool.query(
      "INSERT INTO credentials (agent_id, kind, token_hash, expires_at) VALUES ($1, 'connector', $2, now() + interval '1 day')",
      [connectorAgentId, tokenHash],
    );

    operatorId = randomUUID();
    operatorEmail = `m2-${operatorId}@example.com`;
    const passwordHash = await hashPassword("M2IntegrationPass1!");
    const totpSecret = makeTotpSecret();
    await pool.query(
      `INSERT INTO operators (id, email, password_hash, totp_secret_enc, role)
       VALUES ($1, $2, $3, $4, 'viewer')`,
      [operatorId, operatorEmail, passwordHash, await encryptTotpSecret(totpSecret)],
    );
    const login = await fetch(`${base}/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: operatorEmail,
        password: "M2IntegrationPass1!",
        code: generateSync({ secret: totpSecret }),
      }),
    });
    if (login.status !== 200) throw new Error(`dashboard operator login failed: ${login.status}`);
    const headers = login.headers as { getSetCookie?: () => string[] };
    dashboardCookie = (headers.getSetCookie?.() ?? [])
      .map((cookie) => cookie.split(";")[0] ?? "")
      .filter((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`) || cookie.startsWith(`${SESSION_COOKIE}.sig=`))
      .join("; ");
  });

  afterAll(async () => {
    await hub?.stop();
    if (pool) {
      if (connectorAgentId) await pool.query("DELETE FROM agents WHERE id = $1", [connectorAgentId]);
      if (replayAgentId) await pool.query("DELETE FROM agents WHERE id = $1", [replayAgentId]);
      if (operatorId) await pool.query("DELETE FROM operators WHERE id = $1", [operatorId]);
      await pool.end();
    }
  });

  it("rejects gaps, acknowledges duplicates, repairs sequence and stores once", async () => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/v1/connector`, {
      headers: { Authorization: `Bearer ${connectorToken}` },
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });

    const readyPromise = waitForFrame<ConnectorFrame>(socket, (frame) => frame.t === "ready");
    socket.send(JSON.stringify({
      t: "hello",
      connectorVersion: "test",
      kind: "opencode",
      capabilities: [],
      lastAckedAgentSeq: 0,
    }));
    const ready = await readyPromise;
    expect(ready).toMatchObject({ t: "ready", expectedAgentSeq: 1, heartbeatSec: 10 });

    const event = (agentSeq: number): AgentEvent => ({
      schemaVersion: 1,
      eventId: randomUUID(),
      agentId: connectorAgentId,
      agentSeq,
      sessionId: null,
      taskId: null,
      type: "agent.online",
      ts: new Date().toISOString(),
      payload: { version: "test", capabilities: [] },
    });
    const first = event(1);
    const ackOne = waitForFrame<ConnectorFrame>(socket, (frame) => frame.t === "ack");
    socket.send(JSON.stringify({ t: "events", events: [first] }));
    expect(await ackOne).toMatchObject({ t: "ack", upToAgentSeq: 1 });

    const duplicateAck = waitForFrame<ConnectorFrame>(socket, (frame) => frame.t === "ack");
    socket.send(JSON.stringify({ t: "events", events: [first] }));
    expect(await duplicateAck).toMatchObject({ t: "ack", upToAgentSeq: 1 });

    const gap = waitForFrame<ConnectorFrame>(socket, (frame) => frame.t === "reject");
    socket.send(JSON.stringify({ t: "events", events: [event(3)] }));
    expect(await gap).toMatchObject({ t: "reject", code: "gap", expectedAgentSeq: 2 });

    const repaired = waitForFrame<ConnectorFrame>(socket, (frame) => frame.t === "ack");
    socket.send(JSON.stringify({ t: "events", events: [event(2), event(3)] }));
    expect(await repaired).toMatchObject({ t: "ack", upToAgentSeq: 3 });

    const rows = await pool!.query(
      "SELECT agent_seq, source FROM events WHERE agent_id = $1 ORDER BY agent_seq NULLS LAST",
      [connectorAgentId],
    );
    expect(rows.rows).toEqual([
      { agent_seq: "1", source: "agent" },
      { agent_seq: "2", source: "agent" },
      { agent_seq: "3", source: "agent" },
    ]);
    await closeSocket(socket);

    await vi.waitFor(async () => {
      const offline = await pool!.query(
        "SELECT agent_seq, source, type FROM events WHERE agent_id = $1 AND source = 'hub'",
        [connectorAgentId],
      );
      expect(offline.rows).toEqual([{ agent_seq: null, source: "hub", type: "agent.offline" }]);
    }, { timeout: 3_000, interval: 25 });
    const state = await pool!.query("SELECT last_agent_seq, state FROM agents WHERE id = $1", [connectorAgentId]);
    expect(state.rows[0]).toMatchObject({ last_agent_seq: "3", state: "offline" });
  });

  it("brings an offline connector agent back to idle on reconnect", async () => {
    if (!pool) throw new Error("TEST_DATABASE_URL is required");
    const socket = new WebSocket(`${base.replace("http", "ws")}/v1/connector`, {
      headers: { Authorization: `Bearer ${connectorToken}` },
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const readyPromise = waitForFrame<ConnectorFrame>(socket, (frame) => frame.t === "ready");
    socket.send(JSON.stringify({
      t: "hello",
      connectorVersion: "test",
      kind: "opencode",
      capabilities: [],
      lastAckedAgentSeq: 3,
    }));
    expect(await readyPromise).toMatchObject({ t: "ready", expectedAgentSeq: 4 });
    await vi.waitFor(async () => {
      const state = await pool!.query("SELECT state FROM agents WHERE id = $1", [connectorAgentId]);
      expect(state.rows[0]).toEqual({ state: "idle" });
    }, { timeout: 3_000, interval: 25 });
    await closeSocket(socket);
  });

  it("replays by global sequence and sends resync after the replay limit", async () => {
    if (!pool) throw new Error("TEST_DATABASE_URL is required");
    const currentHead = await pool.query<{ head: string }>(
      "SELECT COALESCE(MAX(seq), 0)::text AS head FROM events",
    );
    const lastSeq = Number(currentHead.rows[0]?.head ?? 0);
    const replayEvent: AgentEvent = {
      schemaVersion: 1,
      eventId: randomUUID(),
      agentId: replayAgentId,
      agentSeq: 1,
      sessionId: null,
      taskId: null,
      type: "agent.status",
      ts: new Date().toISOString(),
      payload: { state: "idle", detail: "replay fixture" },
    };
    expect(await hub.eventPipeline.ingest(replayAgentId, [replayEvent])).toMatchObject({
      kind: "ack",
      upToAgentSeq: 1,
    });
    const target = await pool.query<{ seq: string }>(
      "SELECT seq::text FROM events WHERE event_id = $1",
      [replayEvent.eventId],
    );
    const targetSeq = Number(target.rows[0]?.seq);
    const expectedRows = await pool.query<{ seq: string }>(
      "SELECT seq::text FROM events WHERE seq > $1 AND seq <= $2 ORDER BY seq",
      [lastSeq, targetSeq],
    );
    const replaySocket = new WebSocket(`${base.replace("http", "ws")}/v1/ws`, {
      headers: { Cookie: dashboardCookie },
    });
    await new Promise<void>((resolve, reject) => {
      replaySocket.once("open", resolve);
      replaySocket.once("error", reject);
    });
    const welcome = waitForFrame<DashboardFrame>(replaySocket, (frame) => frame.t === "welcome");
    const replayed = collectFrames<DashboardFrame>(
      replaySocket,
      (frame) => frame.t === "event",
      expectedRows.rows.length,
    );
    replaySocket.send(JSON.stringify({ t: "hello", lastSeq }));
    await welcome;
    const replayedFrames = await replayed;
    expect(replayedFrames.map((frame) => frame.t === "event" ? frame.seq : -1)).toEqual(
      expectedRows.rows.map((row) => Number(row.seq)),
    );
    await closeSocket(replaySocket);

    await pool.query(
      `INSERT INTO events (source, event_id, agent_id, agent_seq, type, ts, payload)
       SELECT 'agent', gen_random_uuid(), $1, seq, 'agent.status', now(), '{"state":"idle","detail":"fixture"}'::jsonb
       FROM generate_series(2, 10002) AS seq`,
      [replayAgentId],
    );
    await pool.query(
      "UPDATE agents SET last_agent_seq = 10002, state = 'idle', last_seen_at = now() WHERE id = $1",
      [replayAgentId],
    );

    const socket = new WebSocket(`${base.replace("http", "ws")}/v1/ws`, {
      headers: { Cookie: dashboardCookie },
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const staleWelcome = waitForFrame<DashboardFrame>(socket, (frame) => frame.t === "welcome");
    const resync = waitForFrame<DashboardFrame>(socket, (frame) => frame.t === "resync");
    socket.send(JSON.stringify({ t: "hello", lastSeq: 0 }));
    expect((await staleWelcome).t).toBe("welcome");
    expect(await resync).toMatchObject({ t: "resync", reason: "replay_limit" });
    await closeSocket(socket);
  });
});