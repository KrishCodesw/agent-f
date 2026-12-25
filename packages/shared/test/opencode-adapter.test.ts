import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { AgentEventSchema, type AgentEvent } from "../src/schemas.js";
import { mapOpenCodeEvent, type OpenCodeEvent } from "../src/opencode-adapter.js";

const AGENT_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d480";
const TASK_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d483";

type UnsequencedEvent = Omit<AgentEvent, "agentSeq">;

async function loadFixture(name: string): Promise<OpenCodeEvent[]> {
  const text = await readFile(new URL(`../fixtures/opencode/${name}.jsonl`, import.meta.url), "utf8");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as OpenCodeEvent);
}

function mappedEvents(events: OpenCodeEvent[]): UnsequencedEvent[] {
  const out: UnsequencedEvent[] = [];
  for (const event of events) {
    out.push(...mapOpenCodeEvent(AGENT_ID, TASK_ID, event));
  }
  return out;
}

function validate(events: UnsequencedEvent[]): void {
  for (const event of events) {
    expect(() => AgentEventSchema.parse({ ...event, agentSeq: 1 })).not.toThrow();
  }
}

describe("OpenCodeAdapter mapping (contract)", () => {
  it("maps a text reply to message.chunk, message.chunk, message.final then task.finished succeeded", async () => {
    const events = mappedEvents(await loadFixture("text-reply"));
    expect(events.map((e) => e.type)).toEqual(["message.chunk", "message.chunk", "message.final", "task.finished"]);
    expect(events[0]!.payload).toEqual({ role: "assistant", text: "Hello " });
    expect(events[1]!.payload).toEqual({ role: "assistant", text: "world" });
    expect(events[2]!.payload).toMatchObject({ role: "assistant", text: "Hello world", truncated: false });
    expect(events[3]!.payload).toMatchObject({ outcome: "succeeded", costUsd: 0, durationMs: 0 });
    validate(events);
  });

  it("maps a tool use to tool.call, tool.result, message.final then task.finished succeeded", async () => {
    const events = mappedEvents(await loadFixture("tool-use"));
    expect(events.map((e) => e.type)).toEqual([
      "message.chunk",
      "tool.call",
      "message.chunk",
      "tool.result",
      "message.final",
      "task.finished",
    ]);
    expect(events[1]!.payload).toMatchObject({
      callId: "call_00000000000000001",
      name: "read_file",
      input: { path: "/workspace" },
      truncated: false,
    });
    expect(events[3]!.payload).toMatchObject({
      callId: "call_00000000000000001",
      ok: true,
      outputPreview: "package.json\nREADME.md\nsrc/",
      truncated: false,
    });
    expect(events[4]!.payload).toEqual({ role: "assistant", text: "Here are the files in the workspace.", truncated: false });
    expect(events[5]!.payload).toMatchObject({ outcome: "succeeded" });
    validate(events);
  });

  it("maps a permission request to tool.call only (approval handled via handler)", async () => {
    const events = mappedEvents(await loadFixture("permission"));
    expect(events.map((e) => e.type)).toEqual(["message.chunk", "tool.call"]);
    expect(events[1]!.payload).toMatchObject({ callId: "call_00000000000000002", name: "delete_file" });
    validate(events);
  });

  it("maps session.execution.succeeded to task.finished succeeded", () => {
    const event = {
      type: "session.execution.succeeded",
      id: "evt_00000000000000001",
      created: 1734000000000,
      data: { sessionID: "s_f47ac10b-58cc-4372-a567-0e02b2c3d502" },
    } as OpenCodeEvent;
    const events = mapOpenCodeEvent(AGENT_ID, TASK_ID, event);
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("task.finished");
    expect(events[0]!.payload).toMatchObject({ outcome: "succeeded", costUsd: 0, durationMs: 0 });
    validate(events);
  });

  it("maps a failed execution to task.finished with outcome failed", async () => {
    const events = mappedEvents(await loadFixture("failure"));
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("task.finished");
    expect(events[0]!.payload).toMatchObject({ outcome: "failed", costUsd: 0, durationMs: 0 });
    validate(events);
  });
});
