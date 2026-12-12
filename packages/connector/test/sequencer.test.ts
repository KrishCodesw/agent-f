import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Sequencer, type UnsequencedAgentEvent } from "../src/sequencer.js";

const agentId = "00000000-0000-4000-8000-000000000001";
const eventBase: UnsequencedAgentEvent = {
  schemaVersion: 1,
  eventId: "00000000-0000-4000-8000-000000000002",
  agentId,
  sessionId: null,
  taskId: null,
  type: "agent.online",
  ts: "2026-01-01T00:00:00.000Z",
  payload: { version: "1.0.0", capabilities: [] },
};

describe("Sequencer", () => {
  let directory: string | undefined;

  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it("assigns ordered sequences and replays events after reopening", async () => {
    directory = await mkdtemp(join(tmpdir(), "agent-hub-outbox-"));
    const path = join(directory, "agent.outbox.jsonl");
    const sequencer = new Sequencer(agentId, path);
    await sequencer.initialize();

    const first = await sequencer.append([
      eventBase,
      { ...eventBase, eventId: "00000000-0000-4000-8000-000000000003" },
    ]);
    expect(first.map((event) => event.agentSeq)).toEqual([1, 2]);
    await sequencer.close();

    const reopened = new Sequencer(agentId, path);
    await reopened.initialize();
    expect(reopened.eventsFrom(1).map((event) => event.agentSeq)).toEqual([1, 2]);
    await reopened.close();
  });

  it("persists acknowledgement checkpoints across restarts", async () => {
    directory = await mkdtemp(join(tmpdir(), "agent-hub-outbox-"));
    const path = join(directory, "agent.outbox.jsonl");
    const sequencer = new Sequencer(agentId, path);
    await sequencer.initialize();
    await sequencer.append([eventBase]);
    await sequencer.acknowledge(1);
    await sequencer.close();

    const reopened = new Sequencer(agentId, path);
    await reopened.initialize();
    expect(reopened.lastAckedAgentSeq).toBe(1);
    expect(reopened.eventsFrom(2)).toEqual([]);
    const next = await reopened.append([
      { ...eventBase, eventId: "00000000-0000-4000-8000-000000000004" },
    ]);
    expect(next[0]?.agentSeq).toBe(2);
    expect(reopened.eventsFrom(2).map((event) => event.agentSeq)).toEqual([2]);
    expect(await readFile(path, "utf8")).toContain('"agentSeq":2');
    await reopened.close();
  });

  it("serializes concurrent appends and rejects oversized payloads without consuming a sequence", async () => {
    directory = await mkdtemp(join(tmpdir(), "agent-hub-outbox-"));
    const sequencer = new Sequencer(agentId, join(directory, "agent.outbox.jsonl"));
    await sequencer.initialize();

    const oversized = { ...eventBase, payload: { text: "x".repeat(65 * 1024) } };
    await expect(sequencer.append([oversized])).rejects.toThrow("Event payload exceeds 64 KB");
    const [first, second] = await Promise.all([
      sequencer.append([eventBase]),
      sequencer.append([{ ...eventBase, eventId: "00000000-0000-4000-8000-000000000003" }]),
    ]);
    expect([first[0]?.agentSeq, second[0]?.agentSeq]).toEqual([1, 2]);
    await sequencer.close();
  });
});