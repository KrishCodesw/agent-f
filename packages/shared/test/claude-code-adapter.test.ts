import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { AgentEventSchema, type AgentEvent } from "../src/schemas.js";
import { mapSDKMessage, type SDKMessage } from "../src/claude-code-adapter.js";

const AGENT_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d480";
const TASK_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d483";

type UnsequencedEvent = Omit<AgentEvent, "agentSeq">;

async function loadFixture(name: string): Promise<SDKMessage[]> {
  const text = await readFile(new URL(`../fixtures/claude-code/${name}.jsonl`, import.meta.url), "utf8");
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as SDKMessage);
}

function mappedEvents(messages: SDKMessage[]): UnsequencedEvent[] {
  const events: UnsequencedEvent[] = [];
  for (const message of messages) {
    events.push(...mapSDKMessage(AGENT_ID, TASK_ID, message));
  }
  return events;
}

describe("ClaudeCodeAdapter mapping (contract)", () => {
  it("maps a text reply to message.chunk then task.finished", async () => {
    const events = mappedEvents(await loadFixture("text-reply"));
    expect(events).toHaveLength(2);
    expect(events[0]!.type).toBe("message.chunk");
    expect(events[0]!.payload).toEqual({ role: "assistant", text: "ok" });
    expect(events[1]!.type).toBe("task.finished");
    expect(events[1]!.payload).toMatchObject({
      outcome: "succeeded",
      summary: "ok",
      costUsd: 0.00052,
      durationMs: 1420,
    });
    for (const event of events) {
      expect(() => AgentEventSchema.parse({ ...event, agentSeq: 1 })).not.toThrow();
    }
  });

  it("maps a tool use to tool.call then task.finished", async () => {
    const events = mappedEvents(await loadFixture("tool-use"));
    expect(events).toHaveLength(2);
    expect(events[0]!.type).toBe("tool.call");
    expect(events[0]!.payload).toMatchObject({
      callId: "tool_00000000000000001",
      name: "Read",
      input: { file_path: "/workspace" },
      truncated: false,
    });
    expect(events[1]!.type).toBe("task.finished");
    expect(events[1]!.payload).toMatchObject({
      outcome: "succeeded",
      costUsd: 0.0011,
      durationMs: 2300,
    });
    for (const event of events) {
      expect(() => AgentEventSchema.parse({ ...event, agentSeq: 1 })).not.toThrow();
    }
  });

  it("maps a failure result to task.finished with outcome failed", async () => {
    const events = mappedEvents(await loadFixture("failure"));
    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe("task.finished");
    expect(events[0]!.payload).toMatchObject({
      outcome: "failed",
      costUsd: 0.0001,
      durationMs: 800,
    });
    expect(() => AgentEventSchema.parse({ ...events[0], agentSeq: 1 })).not.toThrow();
  });
});
