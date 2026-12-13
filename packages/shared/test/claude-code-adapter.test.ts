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

function validate(events: UnsequencedEvent[]): void {
  for (const event of events) {
    expect(() => AgentEventSchema.parse({ ...event, agentSeq: 1 })).not.toThrow();
  }
}

describe("ClaudeCodeAdapter mapping (contract)", () => {
  it("maps a text reply to message.chunk, message.final then task.finished", async () => {
    const events = mappedEvents(await loadFixture("text-reply"));
    expect(events.map((e) => e.type)).toEqual(["message.chunk", "message.final", "task.finished"]);
    expect(events[0]!.payload).toEqual({ role: "assistant", text: "ok" });
    expect(events[1]!.payload).toMatchObject({ role: "assistant", text: "ok", truncated: false });
    expect(events[2]!.payload).toMatchObject({
      outcome: "succeeded",
      summary: "ok",
      costUsd: 0.00052,
      durationMs: 1420,
    });
    validate(events);
  });

  it("maps a tool use to tool.call, tool.result, message.final then task.finished", async () => {
    const events = mappedEvents(await loadFixture("tool-use"));
    expect(events.map((e) => e.type)).toEqual([
      "tool.call",
      "tool.result",
      "message.chunk",
      "message.final",
      "task.finished",
    ]);
    expect(events[0]!.payload).toMatchObject({
      callId: "tool_00000000000000001",
      name: "Read",
      input: { file_path: "/workspace" },
      truncated: false,
    });
    expect(events[1]!.payload).toMatchObject({
      callId: "tool_00000000000000001",
      ok: true,
      outputPreview: "package.json\nREADME.md\nsrc/",
      truncated: false,
    });
    expect(events[2]!.payload).toEqual({ role: "assistant", text: "Here are the files in the workspace." });
    expect(events[3]!.payload).toMatchObject({ role: "assistant", truncated: false });
    expect(events[4]!.payload).toMatchObject({
      outcome: "succeeded",
      costUsd: 0.0011,
      durationMs: 2300,
    });
    validate(events);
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
    validate(events);
  });
});
