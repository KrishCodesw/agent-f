import type { HubEvent } from "../../shared/src/schemas.js";

export interface DashboardEvent {
  seq: number;
  event: HubEvent;
}

function stringField(event: HubEvent, field: string): string {
  const value = (event.payload as Record<string, unknown>)[field];
  return typeof value === "string" ? value : "";
}

// Spec 7.4: adapters send message.chunk every 250 ms and then message.final.
// The activity list groups consecutive chunks of one message into one row.
// When the matching message.final arrives, it replaces the chunks because it
// holds the complete response.
export function groupMessageEvents(events: DashboardEvent[]): DashboardEvent[] {
  const result: DashboardEvent[] = [];
  let pending: DashboardEvent[] = [];

  const flush = (): void => {
    const first = pending[0];
    if (!first) return;
    const text = pending.map((item) => stringField(item.event, "text")).join("");
    const payload = { ...(first.event.payload as Record<string, unknown>), text };
    result.push({
      seq: first.seq,
      // The event type stays message.chunk, whose payload has role and text.
      event: { ...first.event, payload } as HubEvent,
    });
    pending = [];
  };

  for (const item of events) {
    const type = item.event.type;
    if (type === "message.chunk") {
      const previous = pending[0];
      if (
        previous
        && previous.event.taskId === item.event.taskId
        && stringField(previous.event, "role") === stringField(item.event, "role")
      ) {
        pending.push(item);
      } else {
        flush();
        pending.push(item);
      }
      continue;
    }
    if (type === "message.final") {
      const previous = pending[0];
      if (previous && previous.event.taskId === item.event.taskId) {
        pending = [];
      } else {
        flush();
      }
      result.push(item);
      continue;
    }
    flush();
    result.push(item);
  }
  flush();
  return result;
}
