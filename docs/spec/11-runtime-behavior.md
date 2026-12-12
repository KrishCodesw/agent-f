## 11 Runtime behavior

### 11.1 Event pipeline

The hub does these steps for each event batch from a connector or the MCP gateway:

1. Validate each event with the zod schema. Reject an invalid batch with the code `schema`.
2. Compare `agentSeq` with the expected value (section 7.3). Drop duplicates. Reject a gap.
3. Put the events in the write queue of the agent. One queue exists for each agent. This keeps the order.
4. Write the events to the `events` table in one transaction. The writer flushes every 20 ms or at 100 events.
5. In the same transaction, update `agents.last_agent_seq`, `agents.last_seen_at`, and `agents.state`.
6. After the commit, send an `ack` to the producer.
7. Send each event to all dashboard sockets that are subscribed. Figure 5 shows this flow.

Each dashboard socket has a queue of 5,000 messages. When the queue is full, the hub sends `resync` and closes the socket with the code 4000. The dashboard then connects again.

### 11.2 State machines

Figure 7 shows the states. The hub changes the agent state when it stores these events:

| From | Event | To |
| --- | --- | --- |
| `offline` | `agent.online` | `idle` |
| `idle` | `task.started` | `working` |
| `working` | `approval.requested` | `waiting_approval` |
| `waiting_approval` | `approval.decided` | `working` |
| `working` | `task.finished` | `idle` |
| Any state except `offline` | `error` with `retryable` false | `error` |
| `error` | `agent.status` with state `idle` | `idle` |
| Any state | `agent.offline` | `offline` |

A task changes from `queued` to `running` when the hub stores `task.started`. It changes to `succeeded`, `failed`, or `cancelled` when the hub stores `task.finished`. The hub sets a running task to `failed` with the code `agent_lost` when its agent stays offline for 120 seconds.

### 11.3 Presence

| Lane | The agent is online when | The hub sets offline when |
| --- | --- | --- |
| A and B | The WebSocket is open and `ready` was sent. | The socket closes, or 3 heartbeats (30 seconds) are missed. |
| C | An MCP session is open. | No tool call arrives for 120 seconds. |

The presence sweep runs every 10 seconds. The hub stores an `agent.offline` event each time it sets an agent offline.

The hub-generated event uses `source: hub` and `agentSeq: null`; it does not advance the producer sequence.

### 11.4 Approvals

1. The adapter calls the approval handler. The hub inserts an `approvals` row with `expires_at` set to 10 minutes later. It stores `approval.requested`.
2. The dashboard shows the approval in the approval queue and on the agent card.
3. The operator sends the decision. The hub runs `UPDATE approvals SET state = ... WHERE id = ... AND state = 'pending' RETURNING *`. If no row returns, the hub answers with the HTTP status 409.
4. The hub stores `approval.decided`. It sends the decision to the agent. For Lane A and B it sends an `approval_decision` command. For Lane C it returns the result of the waiting `request_approval` call.
5. A job runs every 5 seconds. It sets pending approvals past `expires_at` to `expired` and sends the decision `denied`.
6. When the hub starts, it sets all pending approvals to `expired`. The waiting calls in the old process no longer exist.

### 11.5 Policy evaluation

The hub sends the policy list to each adapter when the adapter connects and when an admin changes it. The adapter evaluates the policy for each tool call.

1. Match the tool name to each `tool_pattern`. Ignore case. The character `*` matches any characters.
2. Use policies of the agent first. Then use global policies. Inside a scope, use the lowest `priority` number first.
3. Use the decision of the first match. If no policy matches, use `ask`.

Migration 0004 inserts these global policies:

| Tool pattern | Decision | Priority |
| --- | --- | --- |
| `Read`, `Glob`, `Grep`, `read`, `glob`, `grep`, `list` | `allow` | 10 |
| `WebFetch`, `WebSearch`, `webfetch` | `ask` | 20 |
| `Bash`, `Write`, `Edit`, `bash`, `write`, `edit` | `ask` | 30 |
| `mcp__agent-hub__*` | `allow` | 5 |

### 11.6 Limits

| Item | Limit | Action when exceeded |
| --- | --- | --- |
| Login attempts | 5 failures per 15 minutes for each email and IP address | The hub answers with 429. |
| REST requests | 60 per minute for each operator | 429 |
| Connector frames | 200 per second for each connection | The hub closes the socket with code 4008. |
| Events in one batch | 100 | The hub rejects the batch with the code `batch_size`. |
| WebSocket message size | 1 MB | The hub closes the socket with code 1009. |
| MCP tool calls | 30 per second for each agent | The gateway returns a tool error. |
| Dashboard socket queue | 5,000 messages | The hub sends `resync` and closes the socket. |

### 11.7 Scheduled jobs

| Job | Time | Action |
| --- | --- | --- |
| Approval expiry | Every 5 seconds | Section 11.4, step 5. |
| Presence sweep | Every 10 seconds | Section 11.3. |
| Event retention | Every day at 03:00 UTC | Delete events with `received_at` older than 14 days. |
| Audit retention | Every day at 03:30 UTC | Delete audit rows older than 365 days. |
| Credential expiry | Every hour | Close sockets that use an expired or revoked credential. |
| Database backup | Every day (the `backup` service) | Section 14.4. |

