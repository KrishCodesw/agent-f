## 9 Interface specifications

### 9.1 REST API

All paths start with `/v1`. All bodies are JSON. Authentication uses the session cookie (Chapter 12). Errors use the media type `application/problem+json`.

| Method and path | Role | Purpose |
| --- | --- | --- |
| POST `/auth/login` | none | Start a session with email, password, and TOTP code. |
| POST `/auth/logout` | any | End the session. |
| GET `/me` | any | Return the operator and the CSRF token. |
| GET `/agents` | viewer | List agents with state and current task. |
| POST `/agents` | admin | Create an agent. |
| PATCH `/agents/{id}` | admin | Rename or disable an agent. |
| DELETE `/agents/{id}` | admin | Delete an agent and its data. |
| POST `/agents/{id}/credentials` | admin | Create a credential. The response shows the token one time. |
| DELETE `/credentials/{id}` | admin | Revoke a credential. |
| GET `/agents/{id}/events?afterSeq=&limit=` | viewer | Return events after a sequence number. The limit is 1,000 or less. |
| POST `/agents/{id}/tasks` | operator | Start a task. |
| POST `/agents/{id}/messages` | operator | Send a message to a running task. |
| POST `/agents/{id}/interrupt` | operator | Interrupt the running task. |
| GET `/approvals?state=pending` | viewer | List approvals. |
| POST `/approvals/{id}/decision` | operator | Approve or deny. |
| GET `/policies` and PUT `/policies` | admin | Read and replace the policies. |
| POST `/voice/token` | operator | Return a LiveKit token for a room with one agent. |
| GET `/healthz` | none | Return 200 if the process runs. |
| GET `/readyz` | none | Return 200 if the database answers. |

A request that changes data must have the header `X-CSRF-Token`. The metrics endpoint `/metrics` is on the internal port 9100 and is not routed by Caddy.

### 9.2 Dashboard WebSocket

The dashboard connects to `wss://HOST/v1/ws` with the session cookie. Messages are JSON objects with a `t` field.

| Direction | `t` | Fields | Meaning |
| --- | --- | --- | --- |
| Client to hub | `hello` | `lastSeq` | The client asks to resume after this global sequence number. |
| Hub to client | `welcome` | `headSeq`, `serverTime` | The hub accepts the client. |
| Hub to client | `event` | `seq`, `event` | One event. |
| Hub to client | `resync` | `reason` | The gap is too large. The client loads a snapshot with `GET /agents` and starts again. |
| Both | `ping`, `pong` | none | Keep-alive every 20 seconds. |

After `hello`, the hub sends all events with `seq` higher than `lastSeq`, up to 10,000. If more events exist, the hub sends `resync`.

The `event` field contains an `AgentEvent` or a hub-generated `HubOfflineEvent` from section 7.1. The dashboard orders both types by the global `seq` field.

### 9.3 Connector WebSocket

The connector connects to `wss://HOST/v1/connector` with the header `Authorization: Bearer TOKEN`.

| Direction | `t` | Fields | Meaning |
| --- | --- | --- | --- |
| Connector to hub | `hello` | `connectorVersion`, `kind`, `capabilities`, `lastAckedAgentSeq` | First frame after connection. |
| Hub to connector | `ready` | `expectedAgentSeq`, `heartbeatSec` | The hub accepts the connector. `heartbeatSec` is 10. |
| Connector to hub | `events` | `events` (1 to 100 items) | A batch of events. |
| Hub to connector | `ack` | `upToAgentSeq` | The hub stored all events up to this number. |
| Hub to connector | `command` | `command` | A command for the agent. |
| Connector to hub | `approval_request` | `request` (`approvalId`, `taskId`, `tool`, `input`, `reason`, `expiresAt`) | Ask the operator to decide whether a tool call can run. |
| Hub to connector | `policies` | `policies` (`agentId`, `toolPattern`, `decision`, `priority`) | Replace the policies used for tool decisions. Sent on connect and after an admin change. |
| Connector to hub | `result` | `result` | The command result. |
| Hub to connector | `reject` | `code`, `expectedAgentSeq` | The hub rejected a batch. |
| Both | `ping`, `pong` | none | The hub closes the connection after 3 missed heartbeats (30 seconds). |

After a break, the connector connects again. The delays are 1, 2, 4, 8, 16, and 30 seconds, with 20 percent random jitter. The delay stays at 30 seconds. After `ready`, the connector sends again all events with `agentSeq` of `expectedAgentSeq` or more.

### 9.4 MCP gateway

The hub serves MCP over the Streamable HTTP transport at `https://HOST/mcp`. The agent must send `Authorization: Bearer TOKEN` with an MCP credential. The credential binds the session to one agent. The gateway offers these tools:

| Tool | Input | Output | Event |
| --- | --- | --- | --- |
| `report_status` | `state` (`idle`, `working`, `waiting`, `error`), `detail` | `ok` | `agent.status` |
| `report_progress` | `taskId`, `text` | `ok` | `message.final` with role `assistant` |
| `get_next_task` | none | `taskId` and `prompt`, or `none` | `task.started` |
| `complete_task` | `taskId`, `outcome`, `summary` | `ok` | `task.finished` |
| `send_message` | `text` | `ok` | `message.final` with role `assistant` |
| `request_approval` | `tool`, `input`, `reason` | `decision` (`approved`, `denied`, `expired`) | `approval.requested`, `approval.decided` |

The tool `request_approval` waits for the operator decision. It returns after at most 10 minutes. Operator messages for an MCP agent wait in a queue. The agent reads them with `get_next_task`. The result of `get_next_task` can also hold an `operatorMessages` list.

