import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { ConnectorClient } from "../src/client.js";
import { Sequencer, type UnsequencedAgentEvent } from "../src/sequencer.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentId = "00000000-0000-4000-8000-000000000001";
const event: UnsequencedAgentEvent = {
  schemaVersion: 1,
  eventId: "00000000-0000-4000-8000-000000000002",
  agentId,
  sessionId: null,
  taskId: null,
  type: "agent.online",
  ts: "2026-01-01T00:00:00.000Z",
  payload: { version: "1.0.0", capabilities: [] },
};

describe("ConnectorClient", () => {
  let directory: string | undefined;
  let client: ConnectorClient | undefined;
  let sequencer: Sequencer | undefined;
  let wsServer: WebSocketServer | undefined;
  let httpServer: Server | undefined;

  afterEach(async () => {
    await client?.stop();
    await sequencer?.close();
    await new Promise<void>((resolve) => wsServer?.close(() => resolve()) ?? resolve());
    await new Promise<void>((resolve) => httpServer?.close(() => resolve()) ?? resolve());
    if (directory) await rm(directory, { recursive: true, force: true });
    client = undefined;
    sequencer = undefined;
    wsServer = undefined;
    httpServer = undefined;
    directory = undefined;
  });

  it("authenticates, sends pending events and applies acknowledgements", async () => {
    directory = await mkdtemp(join(tmpdir(), "agent-hub-client-"));
    sequencer = new Sequencer(agentId, join(directory, "outbox.jsonl"));
    await sequencer.initialize();
    await sequencer.append([event]);

    httpServer = createServer();
    wsServer = new WebSocketServer({ server: httpServer, path: "/v1/connector" });
    const received = new Promise<{ hello: unknown; events: unknown }>((resolve, reject) => {
      wsServer?.once("connection", (socket, request) => {
        const authorization = request.headers.authorization;
        const frames: Record<string, unknown> = {};
        socket.on("message", (data) => {
          const frame = JSON.parse(data.toString()) as { t: string; events?: unknown[] };
          frames[frame.t] = frame;
          if (frame.t === "hello") {
            socket.send(JSON.stringify({ t: "ready", expectedAgentSeq: 1, heartbeatSec: 10 }));
          }
          if (frame.t === "events") {
            socket.send(JSON.stringify({ t: "ack", upToAgentSeq: 1 }));
            resolve({ hello: { authorization, ...frames.hello as object }, events: frame.events });
          }
        });
      });
      setTimeout(() => reject(new Error("connector did not send events")), 2_000);
    });
    await new Promise<void>((resolve) => httpServer?.listen(0, "127.0.0.1", resolve));
    const port = (httpServer?.address() as AddressInfo).port;
    client = new ConnectorClient({
      url: `ws://127.0.0.1:${port}/v1/connector`,
      token: "ahc_test-token",
      connectorVersion: "test",
      kind: "opencode",
      capabilities: [],
      sequencer,
    });

    await client.start();
    const receivedFrames = await received;
    expect(receivedFrames.hello).toMatchObject({
      t: "hello",
      authorization: "Bearer ahc_test-token",
      lastAckedAgentSeq: 0,
    });
    expect(receivedFrames.events).toMatchObject([{ agentSeq: 1, agentId }]);
    expect(sequencer.eventsFrom(2)).toEqual([]);
  });
});