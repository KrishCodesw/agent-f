## 8 Command contract

### 8.1 Envelope

```ts
type Command = {
  schemaVersion: 1;
  commandId: string;        // UUID v7, created by the hub
  agentId: string;
  type: 'start_task' | 'send_message' | 'interrupt' | 'stop_session' | 'approval_decision';
  issuedAt: string;         // ISO 8601 UTC
  issuedBy: string;         // operator UUID, or 'system'
  payload: Record<string, unknown>;
};

type CommandResult = {
  commandId: string;
  status: 'accepted' | 'rejected' | 'done';
  detail?: string;
};
```

### 8.2 Command types

| Type | Payload | Effect |
| --- | --- | --- |
| `start_task` | `taskId`, `prompt` | The adapter starts the task. If a task runs, the hub rejects the command with `agent_busy`. |
| `send_message` | `text`, `via` | The adapter sends the text to the running task as a new user message. |
| `interrupt` | `taskId` | The adapter stops the running task. The task state becomes `cancelled`. |
| `stop_session` | none | The adapter closes the session and releases its resources. |
| `approval_decision` | `approvalId`, `decision` | The adapter continues or blocks the waiting action. |

### 8.3 Delivery rules

1. Delivery is at least once. The adapter keeps the last 1,000 `commandId` values and ignores a repeat.
2. The adapter sends a `CommandResult` with the status `accepted` within 10 seconds. If the hub receives no result in 10 seconds, it marks the command as failed and shows an error to the operator.
3. The hub sends a command only to an agent whose state is not `offline`. For an offline agent, the hub rejects the request with the HTTP status 409.

