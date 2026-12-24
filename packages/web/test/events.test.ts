import { describe, expect, it } from "vitest";
import { groupMessageEvents, type DashboardEvent } from "../src/events.js";

function makeEvent(seq: number, type: string, taskId: string | null, payload: Record<string, unknown>): DashboardEvent {
  return {
    seq,
    event: {
      schemaVersion: 1,
      eventId: `event-${seq}`,
      agentId: "agent-1",
      sessionId: null,
      taskId,
      type,
      ts: "2026-12-24T00:00:00.000Z",
      agentSeq: seq,
      payload,
    },
  };
}

describe("groupMessageEvents", () => {
  it("joins consecutive chunks of one message into one row", () => {
    const grouped = groupMessageEvents([
      makeEvent(1, "message.chunk", "task-1", { role: "assistant", text: "Hello " }),
      makeEvent(2, "message.chunk", "task-1", { role: "assistant", text: "world" }),
      makeEvent(3, "task.finished", "task-1", { outcome: "succeeded" }),
    ]);
    expect(grouped).toHaveLength(2);
    expect((grouped[0]?.event.payload as Record<string, unknown>).text).toBe("Hello world");
  });

  it("keeps chunks for different tasks apart", () => {
    const grouped = groupMessageEvents([
      makeEvent(1, "message.chunk", "task-1", { role: "assistant", text: "a" }),
      makeEvent(2, "message.chunk", "task-2", { role: "assistant", text: "b" }),
    ]);
    expect(grouped).toHaveLength(2);
  });

  it("replaces chunks with the matching message.final", () => {
    const grouped = groupMessageEvents([
      makeEvent(1, "message.chunk", "task-1", { role: "assistant", text: "Hello " }),
      makeEvent(2, "message.chunk", "task-1", { role: "assistant", text: "world" }),
      makeEvent(3, "message.final", "task-1", { role: "assistant", text: "Hello world", truncated: false }),
    ]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.event.type).toBe("message.final");
  });

  it("keeps a message.final that has no preceding chunks", () => {
    const grouped = groupMessageEvents([
      makeEvent(1, "task.started", "task-1", { prompt: "hi" }),
      makeEvent(2, "message.final", "task-1", { role: "assistant", text: "Done", truncated: false }),
    ]);
    expect(grouped).toHaveLength(2);
    expect((grouped[1]?.event.payload as Record<string, unknown>).text).toBe("Done");
  });
});
