## 7 Event contract

### 7.1 Envelope

Every producer sends events in this format. The hub rejects an event that does not match the schema.

```ts
type AgentEvent = {
  schemaVersion: 1;
  eventId: string;          // UUID v7, created by the producer
  agentId: string;          // UUID of the agent
  agentSeq: number;         // starts at 1, increases by 1, never reused
  sessionId: string | null;
  taskId: string | null;
  type: EventType;
  ts: string;               // ISO 8601 UTC, producer clock
  payload: Record<string, unknown>;
};
```

The hub may create a `HubOfflineEvent` when a connector disconnects. It has the same fields, but `agentSeq` is `null`, `source` is `hub`, and its type is `agent.offline`. Hub-generated events do not change the producer's `agentSeq`.

### 7.2 Event types

| Type | Payload fields | Producer |
| --- | --- | --- |
| `agent.online` | `version`, `capabilities` (string list) | Adapter, connector |
| `agent.offline` | `reason` | Hub |
| `agent.status` | `state`, `detail` (up to 500 characters) | Adapter, MCP gateway |
| `task.started` | `prompt` | Adapter |
| `message.chunk` | `role` (`assistant`), `text` | Adapter |
| `message.final` | `role` (`assistant` or `operator`), `text`, `truncated` | Adapter, hub |
| `tool.call` | `callId`, `name`, `input` (truncated), `truncated` | Adapter |
| `tool.result` | `callId`, `ok`, `outputPreview`, `truncated` | Adapter |
| `approval.requested` | `approvalId`, `tool`, `input`, `reason`, `expiresAt` | Hub |
| `approval.decided` | `approvalId`, `decision`, `decidedBy` | Hub |
| `task.finished` | `outcome` (`succeeded`, `failed`, `cancelled`), `summary`, `costUsd`, `durationMs` | Adapter, MCP gateway |
| `error` | `code`, `message`, `retryable` | Any |

### 7.3 Rules

1. A payload must be 64 KB or less. The producer cuts longer text to 32 KB and sets `truncated` to true.
2. The adapter joins streamed text into one `message.chunk` event every 250 ms. It sends a `message.final` event when the message ends.
3. The hub stores an event only one time. The pair (`agentId`, `agentSeq`) is unique. The hub acknowledges a duplicate and drops it.
4. If `agentSeq` is higher than the expected value, the hub rejects the batch with the code `gap` and the expected value. The producer sends again from the expected value.
5. The producer keeps each event until the hub acknowledges it. A connector keeps unacknowledged events in a local outbox file.
6. A new schema version gets a new `schemaVersion` number. The hub accepts the current and the previous version.

