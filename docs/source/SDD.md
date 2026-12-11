# Agent Hub: System Design Document

| Item | Value |
| --- | --- |
| Document ID | AH-SDD-001 |
| Version | 1.0 |
| Date | 10 December 2026 |
| Status | Approved for build |
| Writing standard | ASD-STE100 Simplified Technical English writing rules |

## 1 Purpose and scope

### 1.1 Purpose

This document defines the design of Agent Hub. Agent Hub is a web system. It connects one organization to many software agents. The operator uses the system to see what each agent does. The operator sends tasks and messages to agents. The operator talks to agents by voice. The operator approves or denies risky actions.

### 1.2 Scope

The system supports three kinds of agent:

- Claude Code agents.
- OpenCode agents.
- Any other agent that can call an MCP server.

The system connects to agents in three ways. Each way is a lane. Chapter 5 describes the lanes.

### 1.3 Non-goals

The system does not train models. The system does not bill customers. The system does not share data between installations. One installation serves one organization.

### 1.4 How to read this document

Chapters 3 and 4 give the requirements and the size of the system. Chapters 5 to 9 give the design and the interfaces. Chapters 10 to 13 give the behavior of each part. Chapters 14 to 19 give the deployment, the checks, the procedures, and the design decisions. Chapter 20 holds the diagrams.

## 2 Definitions

| Term | Meaning |
| --- | --- |
| Operator | A person who uses the dashboard. |
| Agent | A software program that does work for the operator. Examples are Claude Code and OpenCode. |
| Hub | The central server process of the system. |
| Adapter | A code module that controls one agent and converts its output to events. |
| Connector | A small program that runs on a remote machine. It hosts adapters and connects to the hub. |
| Lane | One of three ways an agent connects to the hub: A, B, or C. |
| Session | One continuous conversation between the system and one agent. |
| Task | One unit of work that the operator gives to an agent. |
| Event | A record of something that an agent did or said. |
| Command | An instruction that goes from the hub to an agent. |
| Approval | A request for the operator to allow or deny one agent action. |
| Policy | A rule that sets the decision for a tool: allow, ask, or deny. |
| Workspace | The directory in which an agent reads and writes files. |
| MCP | Model Context Protocol. A standard way for an agent to call tools on a server. |
| SFU | Selective forwarding unit. A server that relays real-time audio between WebRTC peers. |

## 3 Requirements

### 3.1 Functional requirements

| ID | Requirement |
| --- | --- |
| FR-01 | The system must show each registered agent with its state, the time of its last event, and its current task. |
| FR-02 | The system must show a live stream of events for each agent. |
| FR-03 | The operator must be able to start a task on an agent. |
| FR-04 | The operator must be able to send a message to a running agent. |
| FR-05 | The operator must be able to interrupt a running task. |
| FR-06 | The system must ask the operator before an agent runs an action that policy marks as ask. |
| FR-07 | The system must deny an approval that the operator does not decide in 10 minutes. |
| FR-08 | The operator must be able to talk to an agent by voice and hear a spoken reply. |
| FR-09 | The system must start and control Claude Code agents through the Claude Agent SDK (Lane A). |
| FR-10 | The system must start and control OpenCode agents through the OpenCode server and SDK (Lane A). |
| FR-11 | A connector must connect agents on remote machines with an outbound connection only (Lane B). |
| FR-12 | The hub must expose an MCP server. An agent must be able to report status, get tasks, and ask for approval through it (Lane C). |
| FR-13 | The system must keep events for 14 days and must let a client replay events by sequence number. |
| FR-14 | The system must keep an audit log of operator and agent actions for 365 days. |
| FR-15 | An admin must be able to create, rename, disable, and delete agents, and create and revoke credentials. |
| FR-16 | The dashboard must recover missed events after a network break without a page reload. |
| FR-17 | The system must support the roles admin, operator, and viewer. A viewer cannot send commands. |
| FR-18 | The system must show the cost and the duration of each finished task when the agent reports them. |

### 3.2 Non-functional requirements

| ID | Requirement |
| --- | --- |
| NFR-01 | Event latency: the 95th percentile must be 500 ms or less from adapter emit to dashboard render. |
| NFR-02 | Command latency: the 95th percentile must be 300 ms or less from hub receipt to adapter receipt. |
| NFR-03 | Availability: the hub API must be available 99.5 percent of each month. One node is acceptable. |
| NFR-04 | The recovery point objective is 24 hours. The recovery time objective is 1 hour. |
| NFR-05 | The system must handle 50 agents, 5 operators, and 200 events per second at peak without event loss. |
| NFR-06 | Voice: the 95th percentile must be 2.5 seconds or less from the end of operator speech to the start of the agent audio reply. |
| NFR-07 | All external traffic must use TLS 1.2 or later. No secret may appear in a log. |
| NFR-08 | After the hub acknowledges an event, the event must be in durable storage. |
| NFR-09 | The dashboard must work in the current and previous major versions of Chrome, Firefox, Safari, and Edge. |
| NFR-10 | The dashboard must meet WCAG 2.2 level AA. |
| NFR-11 | Each interface must have a versioned schema. Contract tests must run in CI. |
| NFR-12 | The system must store all times in UTC. The dashboard shows local time. |

## 4 Capacity

| Item | Value | Basis |
| --- | --- | --- |
| Registered agents | 50 | NFR-05 |
| Agents that work at the same time | 20 | Design assumption |
| Operators | 5 | NFR-05 |
| Events per working agent at peak | 8 per second | Text chunks join every 250 ms (4 per second) plus tool events |
| Peak total event rate | 160 per second | 20 x 8. The design limit is 200 per second. |
| Average event rate | 30 per second | 20 percent duty cycle |
| Events per day | 2.6 million | 30 x 86,400 |
| Average event size in the database | 500 bytes | Measured from the event schema |
| Event data per day | 1.3 GB | 2.6 million x 500 bytes |
| Event retention | 14 days | FR-13 |
| Event storage with indexes | 36 GB | 1.3 GB x 14 x 2 |
| Dashboard fan-out at peak | 1,000 messages per second | 5 operators x 200 events |
| Open WebSocket connections | About 110 | 5 dashboards, 50 connectors, 50 MCP sessions, 5 voice |
| Server size | 4 vCPU, 16 GB RAM, 200 GB SSD | One host for all services |

One PostgreSQL instance handles this load. The hub writes events in batches of up to 100 rows. A message bus is not necessary at this load.

## 5 Architecture

### 5.1 Components

| Component | Runs on | Responsibility |
| --- | --- | --- |
| hub | Server | One Node.js process. It hosts the REST API, the dashboard WebSocket gateway, the connector gateway, the MCP gateway, and the scheduler. |
| web | Browser | The dashboard. A React single-page application that Caddy serves as static files. |
| postgres | Server | PostgreSQL 16. It stores all durable data. |
| connector | Remote machine | A Node.js program. It hosts adapters and opens an outbound WebSocket to the hub. |
| voice-gateway | Server | A Node.js service. It joins LiveKit rooms, sends speech to stt, sends text to the hub, and plays tts audio. |
| livekit | Server | The LiveKit SFU. It carries WebRTC audio between the browser and the voice-gateway. |
| stt | Server | A Python service. It converts speech to text with faster-whisper. |
| tts | Server | A Python service. It converts text to speech with Piper. |
| caddy | Server | The reverse proxy. It ends TLS and routes requests. |
| prometheus, grafana | Server | Metrics storage and dashboards. |

The Compose stack also runs a `runner` container. The `runner` container hosts the Lane A adapters. It is a connector that the Compose stack starts. It uses the connector protocol in section 9.3 over the internal network. It holds no database credential and no hub secret. Lane A and Lane B use the same protocol. The difference is who runs the connector. The Compose stack runs it for Lane A. The administrator installs it on the remote machine for Lane B.

### 5.2 Lanes

| Lane | Name | How the agent connects | Use this lane when |
| --- | --- | --- | --- |
| A | Hub drives | The runner container on the hub host starts the agent. The Claude Code adapter calls the Claude Agent SDK. The OpenCode adapter starts `opencode serve` and calls the OpenCode SDK. | The agent runs on the same host as the hub. |
| B | Connector | A connector on the remote machine runs the same adapters. It opens one outbound WebSocket to the hub. | The agent runs on another machine, for example behind NAT. |
| C | MCP | The agent connects to the hub endpoint /mcp and calls the hub tools. | The agent is not Claude Code or OpenCode, or the agent starts itself. |

All three lanes produce the same events (Chapter 7). The dashboard does not know which lane an agent uses.

### 5.3 Technology

| Area | Choice |
| --- | --- |
| Language | TypeScript 5 on Node.js 24 LTS for hub, connector, voice-gateway, and web. Python 3.12 for stt and tts. |
| Package manager | pnpm workspaces with the packages `hub`, `web`, `connector`, `voice-gateway`, and `shared`. |
| HTTP and WebSocket | Fastify 5 with `@fastify/websocket`. |
| Validation | zod. The `shared` package holds every schema. Hub, connector, and web use the same schemas. |
| Database access | node-postgres (`pg`) with plain SQL migrations (`node-pg-migrate`). |
| Claude Code control | `@anthropic-ai/claude-agent-sdk`. It includes a native Claude Code binary. Authentication uses an API key. |
| OpenCode control | `@opencode-ai/sdk` and the `opencode` CLI. |
| MCP | `@modelcontextprotocol/sdk` with the Streamable HTTP transport. |
| Passwords and TOTP | `argon2` and `otpauth`. |
| Real-time audio | LiveKit server, `livekit-server-sdk`, and `@livekit/rtc-node`. |
| Logs and metrics | `pino` and `prom-client`. |
| Dashboard | React, Vite, and Tailwind CSS. |
| Deployment | Docker Compose on one Linux host. |

### 5.4 Design principles

1. One event model. Every lane converts its input to the same event schema.
2. The event log is the source of truth. The dashboard state comes from events.
3. Remote machines connect outward. The hub never opens a connection to a remote machine.
4. Deny by default. An action runs only when policy allows it or the operator approves it.
5. Every message has an identifier. The system drops duplicates and detects gaps.

## 6 Data design

### 6.1 Entities

The database has these tables: `operators`, `agents`, `credentials`, `sessions`, `tasks`, `events`, `approvals`, `messages`, `policies`, `voice_sessions`, and `audit_log`. Figure 3 shows the relations.

### 6.2 Schema

Run this schema as migration 0001.

```sql
CREATE TABLE operators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  totp_secret_enc bytea NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','operator','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('claude_code','opencode','mcp_generic')),
  lane text NOT NULL CHECK (lane IN ('A','B','C')),
  host_label text NOT NULL,
  workspace_path text,
  state text NOT NULL DEFAULT 'offline'
    CHECK (state IN ('offline','idle','working','waiting_approval','error')),
  last_agent_seq bigint NOT NULL DEFAULT 0,
  last_seen_at timestamptz,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('connector','mcp')),
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  external_session_id text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  session_id uuid REFERENCES sessions(id),
  prompt text NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','succeeded','failed','cancelled')),
  created_by uuid REFERENCES operators(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  summary text,
  cost_usd numeric(10,4),
  duration_ms integer
);
CREATE INDEX tasks_agent_state_idx ON tasks (agent_id, state);

CREATE TABLE events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  agent_seq bigint NOT NULL,
  session_id uuid,
  task_id uuid,
  type text NOT NULL,
  ts timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  UNIQUE (agent_id, agent_seq)
);
CREATE INDEX events_agent_seq_idx ON events (agent_id, seq);
CREATE INDEX events_received_idx ON events (received_at);

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id uuid REFERENCES tasks(id),
  tool_name text NOT NULL,
  input jsonb NOT NULL,
  reason text,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','approved','denied','expired')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by uuid REFERENCES operators(id)
);
CREATE INDEX approvals_pending_idx ON approvals (state, expires_at);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('operator_to_agent','agent_to_operator')),
  via text NOT NULL CHECK (via IN ('text','voice')),
  body text NOT NULL,
  operator_id uuid REFERENCES operators(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid REFERENCES agents(id) ON DELETE CASCADE,
  tool_pattern text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('allow','ask','deny')),
  priority integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE voice_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id uuid NOT NULL REFERENCES operators(id),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  room_name text NOT NULL UNIQUE,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  actor_kind text NOT NULL CHECK (actor_kind IN ('operator','agent','system')),
  actor_id uuid,
  action text NOT NULL,
  target text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_ts_idx ON audit_log (ts);
```

### 6.3 Data rules

1. The `events.seq` column is the global order. Clients use it to resume.
2. The `events.agent_seq` column is the order from one agent. It detects gaps and duplicates.
3. The database stores only the SHA-256 hash of a credential token. The plain token is shown one time, when an admin creates it.
4. A daily job deletes events with `received_at` older than 14 days. A daily job deletes audit rows older than 365 days.
5. A policy with `agent_id` null applies to all agents. A policy for one agent wins over a global policy. A lower `priority` number wins inside the same scope. If no policy matches, the decision is `ask`.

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

### 9.3 Connector WebSocket

The connector connects to `wss://HOST/v1/connector` with the header `Authorization: Bearer TOKEN`.

| Direction | `t` | Fields | Meaning |
| --- | --- | --- | --- |
| Connector to hub | `hello` | `connectorVersion`, `kind`, `capabilities`, `lastAckedAgentSeq` | First frame after connection. |
| Hub to connector | `ready` | `expectedAgentSeq`, `heartbeatSec` | The hub accepts the connector. `heartbeatSec` is 10. |
| Connector to hub | `events` | `events` (1 to 100 items) | A batch of events. |
| Hub to connector | `ack` | `upToAgentSeq` | The hub stored all events up to this number. |
| Hub to connector | `command` | `command` | A command for the agent. |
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

## 10 Adapter design

### 10.1 Adapter interface

All adapters implement this interface. The adapter code is in the `shared` package. The runner and the connector use the same code.

```ts
interface AgentAdapter {
  readonly agentId: string;
  start(): Promise<void>;
  startTask(taskId: string, prompt: string): Promise<void>;
  sendMessage(text: string): Promise<void>;
  interrupt(taskId: string): Promise<void>;
  decide(approvalId: string, decision: 'approved' | 'denied'): Promise<void>;
  stop(): Promise<void>;
  onEvent(handler: (e: Omit<AgentEvent, 'agentSeq'>) => void): void;
  onApprovalRequest(
    handler: (r: ApprovalRequest) => Promise<'approved' | 'denied'>
  ): void;
}
```

Every adapter must follow these rules:

1. The adapter emits events in the order in which they happen.
2. The adapter does not set `agentSeq`. The sequencer of the runner or connector sets it.
3. The adapter joins text and cuts payloads as section 7.3 requires.
4. An error in an event handler must not stop the adapter. The adapter logs the error and emits an `error` event.
5. The `stop()` method releases all child processes and sockets in 5 seconds.

Figure 4 shows the classes.

### 10.2 Claude Code adapter

1. `start()` checks that the variable `ANTHROPIC_API_KEY` is set. If it is not set, the adapter emits an `error` event with the code `no_api_key` and stays offline. The adapter uses an API key. It does not use a claude.ai login.
2. `startTask()` calls `query()` from `@anthropic-ai/claude-agent-sdk` in streaming input mode. The prompt is an asynchronous queue. The queue holds the first user message. The method `sendMessage()` adds later messages to the queue.
3. The options are `cwd` (the agent workspace), `permissionMode` with the value `default`, `model` from the agent config, `abortController`, and `canUseTool`.
4. The adapter keeps the SDK session identifier in `sessions.external_session_id`. After a restart, the adapter passes it to the `resume` option.
5. `canUseTool` receives the tool name and the input. It evaluates the policy (section 11.5). For `allow`, it returns an allow result with the unchanged input. For `deny`, it returns a deny result with a message. For `ask`, it calls the approval handler and waits for the decision.
6. `interrupt()` calls `interrupt()` on the query object. If the query does not end in 5 seconds, the adapter calls `abort()` on the abort controller.

The adapter maps SDK messages to events as follows:

| SDK message | Event |
| --- | --- |
| Assistant text block | `message.chunk`, then `message.final` when the message ends |
| Assistant `tool_use` block | `tool.call` |
| User message with a `tool_result` block | `tool.result` |
| `result` message | `task.finished`. The outcome is `succeeded` when the subtype is `success`. All other subtypes give `failed`. `costUsd` comes from `total_cost_usd`. `durationMs` comes from `duration_ms`. |

### 10.3 OpenCode adapter

1. `start()` chooses a free port from 41000 to 41999. It starts the child process `opencode serve --hostname 127.0.0.1 --port PORT` in the agent workspace. It sets `OPENCODE_SERVER_PASSWORD` to 32 random bytes in base64url.
2. The adapter polls the server health endpoint every 500 ms. If the server does not answer in 20 seconds, the adapter stops the child process and emits an `error` event with the code `server_start_timeout`.
3. The adapter creates a client with `createOpencodeClient` from `@opencode-ai/sdk`. The client sends the server password in the `Authorization` header.
4. `startTask()` creates a session if none is open. It then sends the prompt as a text part with `session.prompt`.
5. The adapter opens the event stream with `event.subscribe()` one time per session. It maps message part updates to `message.chunk` and `message.final`. It maps tool parts to `tool.call` and `tool.result`. It maps the idle state of the session to `task.finished` with the outcome `succeeded`, and a session error to `task.finished` with the outcome `failed`.
6. When OpenCode asks for a permission, the adapter calls the approval handler. It sends the decision to the server through the SDK permission response call.
7. `interrupt()` calls `session.abort`.
8. `stop()` sends SIGTERM to the child process. After 5 seconds it sends SIGKILL.

The runner image pins one version of the `opencode` CLI. The contract tests in Chapter 17 run against that version.

### 10.4 Runner and connector

The runner and the connector are the same program. It reads one YAML file for each agent. The runner reads files from `/etc/agent-hub/agents.d/`. The connector reads the file that the option `--config` names. A SIGHUP signal makes the runner read the folder again.

```yaml
hubUrl: wss://hub.agenthub.example/v1/connector
tokenFile: /etc/agent-hub/build-box-1.token
agentName: build-box-1
kind: claude_code
workspace: /srv/workspaces/build-box-1
model: claude-sonnet-5-5
outbox: /var/lib/agent-hub/build-box-1.outbox.jsonl
```

This document uses the host name `hub.agenthub.example`. Use the real host name of the installation in its place. The runner uses `ws://hub:8080/v1/connector` on the internal network.

The sequencer in the program does these steps:

1. It reads the last `agentSeq` from the outbox file when the program starts.
2. It gives each new event the next `agentSeq` and appends the event to the outbox file. It calls `fsync` after each batch.
3. It sends events to the hub in batches of up to 100 events, each 50 ms or sooner.
4. When an `ack` arrives, it removes the acknowledged events from memory. When the acknowledged part of the file is larger than 10 MB, it writes a new file with the events that remain.

Use this systemd unit on a remote machine for Lane B:

```ini
[Unit]
Description=Agent Hub connector
After=network-online.target
Wants=network-online.target

[Service]
User=agenthub
EnvironmentFile=/etc/agent-hub/connector.env
ExecStart=/usr/bin/node /opt/agent-hub/packages/connector/dist/main.js --config /etc/agent-hub/connector.yaml
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/agent-hub /srv/workspaces

[Install]
WantedBy=multi-user.target
```

The file `connector.env` holds `ANTHROPIC_API_KEY` for Claude Code agents. Set its mode to 600.

### 10.5 MCP agents

The hub binds each MCP session to the agent of its credential. The hub keeps operator messages for an MCP agent in the `messages` table. Run this statement as migration 0002:

```sql
ALTER TABLE messages ADD COLUMN delivered_at timestamptz;
CREATE INDEX messages_undelivered_idx ON messages (agent_id)
  WHERE delivered_at IS NULL AND direction = 'operator_to_agent';
```

The tool `get_next_task` returns the queued operator messages and sets `delivered_at`. The MCP gateway sets the agent state to `offline` when the agent makes no tool call for 120 seconds. An agent must call `report_status` at least every 60 seconds while it works.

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

## 12 Security

### 12.1 Threats and controls

| Asset | Threat | Control |
| --- | --- | --- |
| Operator session | Password guess | Argon2id hashes, mandatory TOTP, lock for 15 minutes after 5 failed logins. |
| Operator session | Cookie theft | The cookie `__Host-ah_session` has the flags HttpOnly, Secure, and SameSite=Strict. The idle timeout is 30 minutes. The absolute timeout is 12 hours. |
| Operator actions | Cross-site request | SameSite=Strict, the `X-CSRF-Token` header, and an Origin check on each WebSocket upgrade. |
| Credentials | Token leak | Only the SHA-256 hash is stored. A credential works for one agent. It expires in 90 days. A revoke closes the socket in 5 seconds. |
| Host and secrets | An agent runs hostile commands | The runner container is hardened (section 12.3). The policy asks the operator before `Bash`, `Write`, and `Edit`. |
| Data in transit | Eavesdropping | Caddy enforces TLS 1.2 or later. Internal services are on a network that has no published ports. |
| Voice | Wrong speech recognition approves an action | Voice cannot approve. Only a click in the dashboard approves. |
| Dashboard | Script in agent output | The dashboard shows agent text as plain text or sanitized Markdown. The Content-Security-Policy blocks inline scripts. |
| Availability | Event flood | The limits in section 11.6. |
| Audit log | Change of past records | A trigger rejects each UPDATE on `audit_log` (migration 0003). |

Run this statement as migration 0003:

```sql
CREATE FUNCTION audit_no_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log rows cannot change';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_no_update();
```

### 12.2 Authentication

1. An operator logs in with email, password, and a TOTP code. The hub hashes passwords with Argon2id (memory 64 MiB, 3 passes, 1 lane).
2. The hub encrypts each TOTP secret with AES-256-GCM. The key is `TOTP_ENC_KEY`.
3. The hub makes a random 256-bit session identifier. It stores only its hash in memory and in a signed cookie. `SESSION_SECRET` signs the cookie.
4. A connector or an MCP agent sends a bearer token. Tokens have the prefix `ahc_` (connector) or `ahm_` (MCP), then 32 random bytes in base64url. The hub compares the SHA-256 hash of the token with `credentials.token_hash` in constant time.
5. The hub writes an audit row for each login, each failed login, each command, each approval decision, and each change to agents, credentials, and policies.

### 12.3 Runner container

The `runner` service in Chapter 14 uses these controls:

- It runs as a user that is not root.
- Its root file system is read-only. The only writable paths are the workspace volume, the state volume, and `/tmp`.
- It drops all Linux capabilities and sets `no-new-privileges`.
- It receives `ANTHROPIC_API_KEY`. It does not receive the database password, `SESSION_SECRET`, or `TOTP_ENC_KEY`.
- It can reach only the hub and the internet. It cannot reach the database, because the database is on a separate network.

### 12.4 Secrets and logs

1. Keep all secrets in `.env`. Set the file mode to 600 and the owner to the deploy user.
2. The logger `pino` removes these fields: `authorization`, `cookie`, `token`, `password`, `apiKey`, and `ANTHROPIC_API_KEY`.
3. The hub never writes a credential token to the database, the logs, or the audit log. It shows the token one time in the response to the create call.

## 13 Voice subsystem

### 13.1 Parts

| Part | Role |
| --- | --- |
| Browser | Captures the microphone and plays audio with the LiveKit client SDK. |
| `livekit` | Relays audio between the browser and the gateway. |
| `voice-gateway` | Joins the room as a participant. It cuts speech into utterances, calls `stt` and `tts`, and talks to the hub. |
| `stt` | `POST /v1/transcribe` takes a WAV file and returns `{text}`. It uses faster-whisper with the model `small.en` on CPU. |
| `tts` | `POST /v1/synthesize` takes `{text}` and returns a WAV file. It uses Piper with the voice `en_US-lessac-medium`. |

The gateway talks to the hub on two internal interfaces. Both need the header `Authorization: Bearer INTERNAL_TOKEN`. Caddy does not route them.

| Interface | Purpose |
| --- | --- |
| `POST /internal/voice/messages` with `{agentId, operatorId, text}` | The hub stores the message with `via` set to `voice`. If the agent is `idle`, the hub starts a task with the text. If the agent is `working`, the hub sends a `send_message` command. |
| WebSocket `/internal/voice/events?agentId=ID` | The hub sends each `message.final` event from the agent and each `approval.requested` event. |

### 13.2 Call flow

Figure 8 shows the flow.

1. The operator selects Call on an agent card. The dashboard sends `POST /v1/voice/token` with the agent identifier.
2. The hub inserts a `voice_sessions` row with the room name `voice-` and a new UUID. It makes a LiveKit access token for the operator. The token is valid for 10 minutes. It allows join, publish audio, and subscribe.
3. The hub sends `POST /rooms` to the gateway with the room name, the agent identifier, and the operator identifier. The gateway joins the room.
4. The browser joins the room through `wss://HUB_HOST/livekit` and publishes the microphone track.
5. The gateway decodes the audio to 16 kHz mono PCM. It measures the energy of each 20 ms frame. An utterance starts when the energy is above -45 dBFS. It ends after 700 ms of energy below that level.
6. The gateway ignores utterances shorter than 300 ms. It cuts utterances longer than 30 seconds.
7. The gateway sends the utterance to `stt`. It sends the text to the hub with `POST /internal/voice/messages`.
8. The gateway asks `tts` to speak the words `Sent to` and the agent name. It plays the audio in the room.
9. When the hub sends a `message.final` event of the agent, the gateway speaks its first 400 characters. If the text is longer, the gateway adds the words `The full text is on the screen.`
10. When the hub sends `approval.requested`, the gateway speaks `Approval needed for` and the tool name. The operator must decide in the dashboard.
11. The call ends when the operator leaves the room or after 5 minutes without speech. The hub sets `voice_sessions.ended_at`.

### 13.3 Rules

1. Voice cannot approve or deny an action.
2. When the operator speaks while audio plays, the gateway stops the audio in 200 ms and clears its queue.
3. The hub allows one active call for each operator and one for each agent.
4. The latency in NFR-06 covers the system part only. It runs from the end of the utterance to the start of the spoken acknowledgement. The time that the agent needs to think is not in the measure.
5. The system part has this budget: end detection 700 ms, speech to text 900 ms, hub 100 ms, first audio from `tts` 500 ms. The total is 2,200 ms.
6. If `stt` or `tts` does not answer in 5 seconds, the gateway sends the event `error` with the code `voice_unavailable` to the hub. The dashboard shows the text of the agent reply instead.

## 14 Deployment

### 14.1 Host

| Item | Value |
| --- | --- |
| Operating system | Ubuntu Server 24.04 LTS |
| Size | 4 vCPU, 16 GB RAM, 200 GB SSD (Chapter 4) |
| Software | Docker Engine 27 or later with the Compose plugin |
| Public addresses | One IPv4 address and one DNS name for `HUB_HOST` |
| Firewall | Allow TCP 80, 443, and 7881. Allow UDP 443 and UDP 50000 to 50200. Deny all other inbound traffic. |
| Time | `chrony` runs. The clock error is below 1 second. |

### 14.2 Installation parameters

The administrator writes these values in `.env` in the repository root. Set the mode to 600.

| Variable | Value | Used by |
| --- | --- | --- |
| `HUB_HOST` | The public DNS name of the installation | caddy, hub |
| `POSTGRES_USER`, `POSTGRES_DB` | `agenthub` | postgres, hub, backup |
| `POSTGRES_PASSWORD` | 32 random bytes in base64url | postgres, hub, backup |
| `SESSION_SECRET` | 32 random bytes in base64 | hub |
| `TOTP_ENC_KEY` | 32 random bytes in base64 | hub |
| `INTERNAL_TOKEN` | 32 random bytes in base64url | hub, voice-gateway, alertmanager |
| `LIVEKIT_API_KEY` | A random string of 16 characters | hub, voice-gateway, livekit |
| `LIVEKIT_API_SECRET` | 32 random bytes in base64url | hub, voice-gateway, livekit |
| `ANTHROPIC_API_KEY` | The API key of the organization | runner only |
| `GRAFANA_ADMIN_PASSWORD` | 24 random characters | grafana |

Make a random value with `openssl rand -base64 32`.

### 14.3 Repository layout

```
agent-hub/
  package.json
  pnpm-workspace.yaml
  pnpm-lock.yaml
  compose.yaml
  .env
  agents.d/                 one YAML file for each Lane A agent
  docker/node.Dockerfile
  docker/caddy.Dockerfile
  deploy/Caddyfile
  deploy/livekit.yaml
  deploy/prometheus.yml
  deploy/alerts.yml
  deploy/alertmanager.yml
  deploy/alertmanager.token
  deploy/grafana-datasource.yml
  services/stt/Dockerfile
  services/stt/main.py
  services/tts/Dockerfile
  services/tts/main.py
  packages/shared/          schemas, adapters, sequencer
  packages/hub/
  packages/web/
  packages/connector/
  packages/voice-gateway/
```

### 14.4 Backup and restore

The `backup` service in the Compose file writes one `pg_dump` file in custom format every 24 hours to the volume `backups`. It deletes files older than 14 days. The recovery point objective is 24 hours (NFR-04). Chapter 18 gives the restore procedure. The administrator copies the volume `backups` to storage outside the host every day. A snapshot of the host disk by the hosting provider also satisfies this rule.

### 14.5 Compose file

The file is `compose.yaml`. Only `caddy` and `livekit` publish ports. The network `data` holds only `postgres`, `hub`, and `backup`. The `runner` is on the network `app` and cannot reach the database.

```yaml
name: agenthub

networks:
  data: {}
  app: {}

volumes:
  pgdata: {}
  backups: {}
  caddy_data: {}
  caddy_config: {}
  workspaces: {}
  runner_state: {}
  stt_models: {}
  prom_data: {}
  grafana_data: {}

services:
  postgres:
    image: postgres:16
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
    volumes:
      - pgdata:/var/lib/postgresql/data
    networks: [data]
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}']
      interval: 10s
      timeout: 5s
      retries: 6

  hub:
    build:
      context: .
      dockerfile: docker/node.Dockerfile
      args:
        PACKAGE: hub
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: 8080
      METRICS_PORT: 9100
      HUB_HOST: ${HUB_HOST}
      DATABASE_URL: postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}
      SESSION_SECRET: ${SESSION_SECRET}
      TOTP_ENC_KEY: ${TOTP_ENC_KEY}
      INTERNAL_TOKEN: ${INTERNAL_TOKEN}
      LIVEKIT_API_KEY: ${LIVEKIT_API_KEY}
      LIVEKIT_API_SECRET: ${LIVEKIT_API_SECRET}
      VOICE_GATEWAY_URL: http://voice-gateway:8090
    depends_on:
      postgres:
        condition: service_healthy
    networks: [data, app]
    healthcheck:
      test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:8080/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
      interval: 15s
      timeout: 5s
      retries: 4

  runner:
    build:
      context: .
      dockerfile: docker/node.Dockerfile
      args:
        PACKAGE: connector
        EXTRA_NPM: opencode-ai
    restart: unless-stopped
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    environment:
      ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY}
      HOME: /state
      AGENTS_DIR: /etc/agent-hub/agents.d
    volumes:
      - ./agents.d:/etc/agent-hub/agents.d:ro
      - workspaces:/srv/workspaces
      - runner_state:/state
    depends_on: [hub]
    networks: [app]

  caddy:
    build:
      context: .
      dockerfile: docker/caddy.Dockerfile
    restart: unless-stopped
    ports: ['80:80', '443:443', '443:443/udp']
    environment:
      HUB_HOST: ${HUB_HOST}
    volumes:
      - caddy_data:/data
      - caddy_config:/config
    depends_on: [hub, livekit]
    networks: [app]

  livekit:
    image: livekit/livekit-server:latest
    restart: unless-stopped
    command: --config /etc/livekit.yaml
    environment:
      LIVEKIT_KEYS: '${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}'
    volumes:
      - ./deploy/livekit.yaml:/etc/livekit.yaml:ro
    ports: ['7881:7881', '50000-50200:50000-50200/udp']
    networks: [app]

  voice-gateway:
    build:
      context: .
      dockerfile: docker/node.Dockerfile
      args:
        PACKAGE: voice-gateway
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: 8090
      METRICS_PORT: 9101
      HUB_URL: http://hub:8080
      LIVEKIT_URL: ws://livekit:7880
      LIVEKIT_API_KEY: ${LIVEKIT_API_KEY}
      LIVEKIT_API_SECRET: ${LIVEKIT_API_SECRET}
      INTERNAL_TOKEN: ${INTERNAL_TOKEN}
      STT_URL: http://stt:8001
      TTS_URL: http://tts:8002
    depends_on: [hub, livekit, stt, tts]
    networks: [app]

  stt:
    build: ./services/stt
    restart: unless-stopped
    volumes:
      - stt_models:/models
    networks: [app]

  tts:
    build: ./services/tts
    restart: unless-stopped
    networks: [app]

  backup:
    image: postgres:16
    restart: unless-stopped
    environment:
      PGPASSWORD: ${POSTGRES_PASSWORD}
    entrypoint: ['/bin/sh', '-c']
    command:
      - |
        while true; do
          pg_dump -h postgres -U ${POSTGRES_USER} -Fc ${POSTGRES_DB} > /backups/agenthub-$$(date -u +%Y%m%dT%H%M%SZ).dump
          find /backups -name 'agenthub-*.dump' -mtime +14 -delete
          sleep 86400
        done
    volumes:
      - backups:/backups
    depends_on:
      postgres:
        condition: service_healthy
    networks: [data]

  prometheus:
    image: prom/prometheus:latest
    restart: unless-stopped
    command:
      - --config.file=/etc/prometheus/prometheus.yml
      - --storage.tsdb.retention.time=30d
    volumes:
      - ./deploy/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - ./deploy/alerts.yml:/etc/prometheus/alerts.yml:ro
      - prom_data:/prometheus
    networks: [app]

  alertmanager:
    image: prom/alertmanager:latest
    restart: unless-stopped
    volumes:
      - ./deploy/alertmanager.yml:/etc/alertmanager/alertmanager.yml:ro
      - ./deploy/alertmanager.token:/etc/alertmanager/token:ro
    networks: [app]

  grafana:
    image: grafana/grafana:latest
    restart: unless-stopped
    environment:
      GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_ADMIN_PASSWORD}
      GF_SERVER_ROOT_URL: https://${HUB_HOST}/grafana/
      GF_SERVER_SERVE_FROM_SUB_PATH: 'true'
    volumes:
      - grafana_data:/var/lib/grafana
      - ./deploy/grafana-datasource.yml:/etc/grafana/provisioning/datasources/datasource.yml:ro
    networks: [app]
```

The hub runs pending migrations at start. It takes a PostgreSQL advisory lock first, so two starts cannot run the same migration.

### 14.6 Dockerfiles and service source

File `docker/node.Dockerfile` builds the hub, the runner, the connector, and the voice gateway. The build argument `PACKAGE` selects the package.

```dockerfile
FROM node:24-slim
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm -r build
ARG EXTRA_NPM=
RUN if [ -n "$EXTRA_NPM" ]; then npm install -g $EXTRA_NPM; fi
RUN mkdir -p /srv/workspaces /state /var/lib/agent-hub \
 && chown -R node:node /srv/workspaces /state /var/lib/agent-hub
ARG PACKAGE
ENV PACKAGE=${PACKAGE}
USER node
CMD ["sh", "-c", "cd /repo/packages/${PACKAGE} && node dist/main.js"]
```

File `docker/caddy.Dockerfile` builds the dashboard and puts it in the Caddy image.

```dockerfile
FROM node:24-slim AS web
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter web build

FROM caddy:2
COPY --from=web /repo/packages/web/dist /srv/web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
```

File `services/stt/Dockerfile`:

```dockerfile
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir faster-whisper fastapi uvicorn python-multipart
COPY main.py .
ENV WHISPER_MODEL=small.en HF_HOME=/models
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8001"]
```

File `services/stt/main.py`:

```python
import io
import os

from fastapi import FastAPI, UploadFile
from faster_whisper import WhisperModel

app = FastAPI()
model = WhisperModel(
    os.environ.get('WHISPER_MODEL', 'small.en'),
    device='cpu',
    compute_type='int8',
)


@app.post('/v1/transcribe')
async def transcribe(file: UploadFile):
    data = await file.read()
    segments, _ = model.transcribe(io.BytesIO(data), language='en', vad_filter=True)
    return {'text': ' '.join(s.text.strip() for s in segments)}


@app.get('/healthz')
def healthz():
    return {'ok': True}
```

File `services/tts/Dockerfile`:

```dockerfile
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir piper-tts fastapi uvicorn
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx /models/
ADD https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json /models/
COPY main.py .
ENV PIPER_MODEL=/models/en_US-lessac-medium.onnx
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8002"]
```

File `services/tts/main.py`:

```python
import os
import subprocess
import tempfile

from fastapi import FastAPI, Response
from pydantic import BaseModel

app = FastAPI()
MODEL = os.environ.get('PIPER_MODEL', '/models/en_US-lessac-medium.onnx')


class Request(BaseModel):
    text: str


@app.post('/v1/synthesize')
def synthesize(req: Request):
    with tempfile.NamedTemporaryFile(suffix='.wav') as out:
        subprocess.run(
            ['piper', '--model', MODEL, '--output_file', out.name],
            input=req.text.encode('utf-8'),
            check=True,
            timeout=30,
        )
        out.seek(0)
        return Response(content=out.read(), media_type='audio/wav')


@app.get('/healthz')
def healthz():
    return {'ok': True}
```

### 14.7 Configuration files

File `deploy/Caddyfile`. The `/internal` and `/metrics` paths are never sent to the hub.

```
{$HUB_HOST} {
	encode zstd gzip

	@blocked path /internal/* /metrics
	respond @blocked 404

	handle /livekit/* {
		uri strip_prefix /livekit
		reverse_proxy livekit:7880
	}

	handle /grafana/* {
		reverse_proxy grafana:3000
	}

	@api path /v1/* /mcp /healthz /readyz
	handle @api {
		reverse_proxy hub:8080
	}

	handle {
		header {
			Strict-Transport-Security max-age=31536000
			X-Content-Type-Options nosniff
			Referrer-Policy no-referrer
			Content-Security-Policy "default-src 'self'; connect-src 'self' wss://{$HUB_HOST}; media-src 'self' blob:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
		}
		root * /srv/web
		try_files {path} /index.html
		file_server
	}
}
```

File `deploy/livekit.yaml`. The keys come from the variable `LIVEKIT_KEYS`.

```yaml
port: 7880
log_level: info
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 50200
  use_external_ip: true
```

File `deploy/prometheus.yml`:

```yaml
global:
  scrape_interval: 15s
rule_files:
  - /etc/prometheus/alerts.yml
alerting:
  alertmanagers:
    - static_configs:
        - targets: ['alertmanager:9093']
scrape_configs:
  - job_name: hub
    static_configs:
      - targets: ['hub:9100']
  - job_name: voice-gateway
    static_configs:
      - targets: ['voice-gateway:9101']
```

File `deploy/alerts.yml`:

```yaml
groups:
  - name: agenthub
    rules:
      - alert: HubMetricsDown
        expr: up{job='hub'} == 0
        for: 2m
        labels:
          severity: critical
        annotations:
          summary: The hub metrics endpoint does not answer.
      - alert: DatabaseWriteErrors
        expr: increase(agenthub_db_write_errors_total[5m]) > 0
        labels:
          severity: critical
        annotations:
          summary: The hub cannot write events to the database.
      - alert: EventFanoutSlow
        expr: histogram_quantile(0.95, sum by (le) (rate(agenthub_event_fanout_seconds_bucket[5m]))) > 0.5
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: The 95th percentile of event delivery is above 500 ms.
      - alert: ApprovalsWaiting
        expr: agenthub_approvals_pending > 10
        for: 15m
        labels:
          severity: warning
        annotations:
          summary: More than 10 approvals wait for a decision.
      - alert: AgentsDisconnecting
        expr: increase(agenthub_agent_disconnects_total[15m]) > 5
        labels:
          severity: warning
        annotations:
          summary: Agents disconnect more than 5 times in 15 minutes.
      - alert: EventsDropped
        expr: increase(agenthub_dropped_events_total{reason!='duplicate'}[10m]) > 0
        labels:
          severity: warning
        annotations:
          summary: The hub dropped events that were not duplicates.
      - alert: VoiceSlow
        expr: histogram_quantile(0.95, sum by (le) (rate(agenthub_voice_turn_seconds_bucket[15m]))) > 2.5
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: The 95th percentile of the voice acknowledgement is above 2.5 seconds.
```

File `deploy/alertmanager.yml`:

```yaml
route:
  receiver: hub
  group_by: [alertname]
  group_wait: 10s
  group_interval: 1m
  repeat_interval: 1h
receivers:
  - name: hub
    webhook_configs:
      - url: http://hub:8080/internal/alerts
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/token
```

File `deploy/grafana-datasource.yml`:

```yaml
apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
```

### 14.8 Ports

| Port | Protocol | Service | Public |
| --- | --- | --- | --- |
| 80, 443 | TCP | caddy | Yes |
| 443 | UDP | caddy (HTTP/3) | Yes |
| 7881 | TCP | livekit (ICE over TCP) | Yes |
| 50000 to 50200 | UDP | livekit (media) | Yes |
| 7880 | TCP | livekit signaling, through Caddy at `/livekit` | No |
| 8080 | TCP | hub API | No |
| 9100 | TCP | hub metrics | No |
| 8090, 9101 | TCP | voice-gateway API and metrics | No |
| 8001, 8002 | TCP | stt, tts | No |
| 5432 | TCP | postgres | No |
| 9090, 9093, 3000 | TCP | prometheus, alertmanager, grafana (Grafana through Caddy at `/grafana`) | No |

## 15 Observability

### 15.1 Logs

Each service writes one JSON object for each log line to standard output. Docker keeps 5 files of 20 MB for each container (`max-size` and `max-file` in `/etc/docker/daemon.json`). Each line has these fields: `ts`, `level`, `msg`, `requestId`, `agentId`, `operatorId`, and `eventType`. Fields that do not apply are not present.

### 15.2 Metrics

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `agenthub_events_total` | counter | `type`, `lane` | Events stored. |
| `agenthub_dropped_events_total` | counter | `reason` | Events not stored. The reasons are `duplicate`, `schema`, and `gap`. |
| `agenthub_event_fanout_seconds` | histogram | none | Time from the database commit to the socket write on the dashboard. |
| `agenthub_db_write_seconds` | histogram | none | Time of one event batch write. |
| `agenthub_db_write_errors_total` | counter | none | Failed batch writes. |
| `agenthub_agents` | gauge | `state` | Agents in each state. |
| `agenthub_ws_connections` | gauge | `kind` | Open sockets. The kinds are `dashboard`, `connector`, and `mcp`. |
| `agenthub_approvals_pending` | gauge | none | Pending approvals. |
| `agenthub_command_ack_seconds` | histogram | `type` | Time from a command to its result. |
| `agenthub_agent_disconnects_total` | counter | `lane` | Lost agent connections. |
| `agenthub_voice_turn_seconds` | histogram | none | Time from the end of an utterance to the start of the spoken acknowledgement. |

### 15.3 Health endpoints

The endpoint `/healthz` returns 200 when the process runs. The endpoint `/readyz` returns 200 when a query `SELECT 1` to the database succeeds in 1 second. Docker uses `/readyz` as the container health check.

### 15.4 Alerts

Prometheus evaluates the rules in `deploy/alerts.yml`. Alertmanager sends each alert to the hub endpoint `/internal/alerts`. The hub writes an audit row with the action `alert.firing` or `alert.resolved`. The hub shows firing alerts in a banner on the dashboard. The hub cannot send a banner when it is down. For that case, the administrator creates an external uptime monitor for `https://HUB_HOST/readyz` (Chapter 18).

### 15.5 Dashboard panels

The administrator creates one Grafana dashboard with these panels:

| Panel | Query |
| --- | --- |
| Agents by state | `sum by (state) (agenthub_agents)` |
| Events per second | `sum(rate(agenthub_events_total[1m]))` |
| Event delivery p95 | `histogram_quantile(0.95, sum by (le) (rate(agenthub_event_fanout_seconds_bucket[5m])))` |
| Command result p95 | `histogram_quantile(0.95, sum by (le, type) (rate(agenthub_command_ack_seconds_bucket[5m])))` |
| Database write p95 | `histogram_quantile(0.95, sum by (le) (rate(agenthub_db_write_seconds_bucket[5m])))` |
| Open sockets | `sum by (kind) (agenthub_ws_connections)` |
| Voice acknowledgement p95 | `histogram_quantile(0.95, sum by (le) (rate(agenthub_voice_turn_seconds_bucket[15m])))` |

## 16 Failure handling

| Failure | Detection | System behavior | Recovery |
| --- | --- | --- | --- |
| Hub process stops | Docker health check | Connectors connect again with back-off and send their outbox. Dashboards connect again with `lastSeq`. Pending approvals expire (section 11.4). | Docker restarts the hub. Normal recovery time is 30 seconds. |
| PostgreSQL stops | `/readyz` fails. Alert `DatabaseWriteErrors`. | The hub does not acknowledge events. Producers keep events in their outbox. REST calls return 503. | Start PostgreSQL. Producers send again. |
| Runner stops | Docker health check. Missed heartbeats. | Lane A agents go offline. A running task becomes `failed` with the code `agent_lost` after 120 seconds. Workspaces stay on the volume. | Docker restarts the runner. The operator starts the tasks again. |
| Network between a connector and the hub breaks | 3 missed heartbeats | The agent goes offline in the dashboard. The connector keeps events in its outbox. An approval request waits at most 10 minutes. After that, the adapter denies the action. | The connector connects again and sends the outbox. |
| LiveKit stops | The call to `/v1/voice/token` fails. | Voice is not available. Text functions work. | Restart `livekit`. |
| `stt` or `tts` stops | `voice_unavailable` error | The dashboard shows the text of the agent reply. | Restart the service. |
| Disk is full | PostgreSQL errors. Alert `DatabaseWriteErrors`. | Same as when PostgreSQL stops. | Delete old backups. Run the retention job. Make the disk larger. |
| Credential leak | Report by a person, or an unknown host in the audit log | The credential works until it is revoked. | Section 18.6. A revoke closes the socket in 5 seconds. |
| Two operators decide the same approval | HTTP status 409 | The first decision wins. | None needed. |
| Clock error on a producer | Difference between `ts` and `received_at` above 5 minutes | The hub uses `received_at` for retention and for latency measures. | Correct the clock with `chrony`. |
| A migration fails | The hub exits at start | Each migration runs in one transaction, so the database does not change. | Section 18.7, rollback. |

## 17 Verification plan

### 17.1 Test levels

| Level | Scope | Tools | Runs |
| --- | --- | --- | --- |
| Unit | Sequencer, policy evaluation, coalescing, token hashing, state transitions | Vitest | Each commit |
| Contract | Each adapter mapping and each zod schema, with event streams recorded from the real Claude Code and OpenCode agents. The recordings are in `packages/shared/fixtures`. | Vitest | Each commit |
| Integration | The real hub, a PostgreSQL service container, a real connector, one real Claude Code agent, and one real OpenCode agent. Each agent runs a task with the instruction to reply with the word ok. | Vitest and Docker Compose | Each pull request |
| End to end | Login, start a task, see events, approve, deny, interrupt, and call by voice | Playwright | Each pull request |
| Load | 20 connector sessions replay recorded events at 8 events per second each for 30 minutes | A Node script in `load/` | Each release |
| Fault | Stop the hub, stop PostgreSQL, and cut the connector network for 60 seconds with `iptables` | A shell script in `chaos/` | Each release |
| Security | The access matrix in section 17.3, a dependency audit with `pnpm audit`, and a scan of the images | Vitest and Trivy | Each pull request |
| Accessibility | Each dashboard page, with axe-core | Playwright | Each pull request |

The API key of the integration tests has a spend limit set in the Anthropic console. The tests use a dedicated workspace directory and the policy `allow` for the tool `Read` only.

### 17.2 Acceptance

| Requirement | Test | Pass condition |
| --- | --- | --- |
| FR-01, FR-02 | End to end | The agent card and the event stream show a task from start to finish. |
| FR-03, FR-04, FR-05 | End to end, integration | The hub receives a result for each command in 10 seconds. The task changes state as section 11.2 requires. |
| FR-06, FR-07 | Integration | A tool call that policy marks as `ask` waits. A decision after 10 minutes is refused with 409. |
| FR-08, NFR-06 | End to end | The p95 of `agenthub_voice_turn_seconds` is 2.5 seconds or less in 50 test utterances. |
| FR-09, FR-10 | Integration | The real Claude Code and OpenCode agents complete a task through Lane A. |
| FR-11 | Fault | After a 60-second network cut, the dashboard shows all events once and in order. |
| FR-12 | Integration | A real MCP client calls all six tools. |
| FR-13, FR-14 | Unit, integration | The retention jobs delete only rows past the limit. |
| FR-16 | End to end | The dashboard shows no gap after the browser goes offline for 30 seconds. |
| FR-17 | Security | The access matrix passes. |
| NFR-01, NFR-05 | Load | The p95 of `agenthub_event_fanout_seconds` is 0.5 seconds or less at 200 events per second. No event is lost. |
| NFR-03, NFR-04 | Fault | The hub is available again in 60 seconds after a restart. A restore from a backup takes 60 minutes or less. |
| NFR-07 | Security | A scan of the logs after the test run finds no token, password, or API key. |
| NFR-10 | Accessibility | axe-core reports no serious or critical issue. |

### 17.3 Access matrix

| Action | Viewer | Operator | Admin | Agent credential |
| --- | --- | --- | --- | --- |
| Read agents and events | Yes | Yes | Yes | No |
| Start task, send message, interrupt | No | Yes | Yes | No |
| Decide an approval | No | Yes | Yes | No |
| Create or revoke a credential | No | No | Yes | No |
| Change policy | No | No | Yes | No |
| Send events for its own agent | No | No | No | Yes |
| Send events for another agent | No | No | No | No |

The security test sends each action with each identity. It checks that the HTTP status is 403 or 401 where the table shows No.

## 18 Procedures

### 18.1 Install the system

1. Prepare the host as section 14.1 requires.
2. Install Docker Engine and the Compose plugin.
3. Copy the repository to `/opt/agent-hub`.
4. Create the DNS record for `HUB_HOST`. Point it to the public address of the host.
5. Write `.env` with the values in section 14.2. Set its mode to 600.
6. Write the internal token to the Alertmanager file: `set -a; . ./.env; set +a; printf %s "$INTERNAL_TOKEN" > deploy/alertmanager.token; chmod 644 deploy/alertmanager.token`.
7. Create the folder `agents.d`.
8. Start the stack: `docker compose up -d --build`.
9. Wait until `docker compose ps` shows the hub as `healthy`.
10. Create the first administrator: `docker compose exec -w /repo/packages/hub hub node dist/cli.js create-admin --email ADMIN_EMAIL`. The command asks for a password. It prints the TOTP setup URI. Scan it with an authenticator application.
11. Open `https://HUB_HOST` and log in.
12. Open `https://HUB_HOST/grafana/`. Log in as `admin` with `GRAFANA_ADMIN_PASSWORD`. Create the dashboard with the panels in section 15.5.
13. Create an external uptime monitor for `https://HUB_HOST/readyz`. Set the interval to 1 minute. Send its alerts to the administrator.
14. Set a daily job that copies the volume `backups` to storage outside the host (section 14.4).

### 18.2 Add a Lane A agent

1. In the dashboard, open Agents and select New agent. Set the name, the kind (`claude_code` or `opencode`), and the lane `A`.
2. Select Create credential. Copy the token. The dashboard shows it one time.
3. On the host, write the token to `agents.d/NAME.token`. Run `chown 1000:1000 agents.d/NAME.token` and `chmod 600 agents.d/NAME.token`.
4. Write the file `agents.d/NAME.yaml`:

```yaml
hubUrl: ws://hub:8080/v1/connector
tokenFile: /etc/agent-hub/agents.d/NAME.token
agentName: NAME
kind: claude_code
workspace: /srv/workspaces/NAME
model: claude-sonnet-5-5
outbox: /state/NAME.outbox.jsonl
```

5. Run `docker compose kill -s HUP runner`.
6. Check that the agent state changes to `idle` in 10 seconds.

### 18.3 Add a Lane B agent

1. Do steps 1 and 2 of section 18.2 with the lane `B`.
2. On the remote machine, install Node.js 24 and pnpm. For OpenCode agents, install the `opencode` CLI.
3. Copy the repository to `/opt/agent-hub`. Run `pnpm install --frozen-lockfile` and `pnpm --filter connector build` in that folder.
4. Create the user `agenthub`. Create the folders `/etc/agent-hub`, `/var/lib/agent-hub`, and the workspace folder. Give the user the folders `/var/lib/agent-hub` and the workspace.
5. Write the token to `/etc/agent-hub/NAME.token` with mode 600 and the owner `agenthub`.
6. Write `/etc/agent-hub/connector.yaml` as in section 10.4. Write `/etc/agent-hub/connector.env` with `ANTHROPIC_API_KEY` for Claude Code agents.
7. Write the systemd unit of section 10.4 to `/etc/systemd/system/agent-hub-connector.service`.
8. Run `systemctl daemon-reload` and `systemctl enable --now agent-hub-connector`.
9. Check that the agent state changes to `idle` in 10 seconds.

### 18.4 Add a Lane C agent

1. In the dashboard, create an agent with the kind `mcp_generic` and the lane `C`. Create a credential. Copy the token.
2. In the MCP client of the agent, set the server URL to `https://HUB_HOST/mcp` and the header `Authorization: Bearer TOKEN`. For a Claude Code agent, run `claude mcp add --transport http agent-hub https://HUB_HOST/mcp --header "Authorization: Bearer TOKEN"`.
3. Tell the agent to call `report_status` at least every 60 seconds while it works.
4. Check that the agent state changes to `idle` after its first `report_status` call.

### 18.5 Rotate a credential

1. Create a new credential for the agent.
2. Write the new token to the token file of the agent.
3. For the runner, run `docker compose kill -s HUP runner`. For a connector, run `systemctl restart agent-hub-connector`.
4. Check that the agent is online.
5. Revoke the old credential.

### 18.6 Revoke a leaked credential

1. Open the agent in the dashboard. Select Revoke on the credential. The connection closes in 5 seconds.
2. Read the audit log for the agent for the time of the leak. Look for commands and events from unknown hosts.
3. Do section 18.5, steps 1 to 4.

### 18.7 Upgrade

1. Make a backup now: `docker compose exec -T postgres pg_dump -U $POSTGRES_USER -Fc $POSTGRES_DB > before-upgrade.dump`.
2. Copy the new version of the repository to `/opt/agent-hub`. Keep `.env` and `agents.d`.
3. Run `docker compose build`.
4. Run `docker compose up -d`.
5. Check that `https://HUB_HOST/readyz` returns 200 and that each agent is online.
6. Start one test task on one agent.

To roll back, put the previous version of the repository in `/opt/agent-hub`, run `docker compose up -d --build`, and do section 18.8 with `before-upgrade.dump`.

### 18.8 Restore the database

1. Copy the dump file to the host.
2. Stop the hub: `docker compose stop hub`.
3. Restore: `docker compose exec -T postgres pg_restore -U $POSTGRES_USER -d $POSTGRES_DB --clean --if-exists < FILE.dump`.
4. Start the hub: `docker compose start hub`.
5. Check that `/readyz` returns 200. Connectors send the events that the restored database does not have.

### 18.9 An agent shows offline

1. Read the logs of the runner or the connector: `docker compose logs --tail 100 runner`.
2. If the log shows `401`, the credential is wrong or expired. Do section 18.5.
3. If the log shows connection errors, check the DNS name, the firewall, and the clock of the machine.
4. If the log shows `no_api_key`, set `ANTHROPIC_API_KEY` and restart the runner or the connector.
5. If the log shows `gap`, the connector sends events again from the number that the hub expects. Wait 30 seconds.

## 19 Design decisions

| Decision | Reason | Cost |
| --- | --- | --- |
| PostgreSQL 16 on one node | It is durable and the load is small (Chapter 4). | No automatic failover. The recovery time is a restore (NFR-04). |
| One event model for all lanes | The dashboard does not depend on the lane. | Each adapter must map the agent output. |
| Connectors open outbound connections only | Agents behind NAT need no open port. | The hub cannot start an agent on a remote machine. |
| The runner is a separate hardened container | An agent that runs shell commands cannot read the database or the hub secrets. | One more container and one more volume. |
| TypeScript in all services except `stt` and `tts` | The schemas and the adapter code are shared. | The Python services have separate contracts. |
| WebSocket for the dashboard | The client sends `lastSeq` and the hub replays missed events. | The hub keeps a queue for each socket. |
| Self-hosted LiveKit | It handles WebRTC for all browsers. | The host needs UDP ports 50000 to 50200. |
| Speech to text by utterance | It is simple and meets the latency budget (section 13.3). | The dashboard shows no partial text while the operator speaks. |
| Voice cannot approve | A wrong recognition must not run a command. | The operator needs one click. |
| Default policy is `ask` | An unknown tool must not run without a decision. | The operator sees more approval requests. |
| API key authentication for Claude Code | A third-party product cannot offer claude.ai login without approval from Anthropic. | The organization pays for usage on the API key. |
| No message bus | The design limit is 200 events per second. | A higher limit needs a different design. |

## 20 Figures

The figures are UML and flow diagrams of the design. The figure numbers match the references in the text.

### Figure 1: Components and lanes

&#91;embedded content: component view, 3 lanes and 1 hub\]

Three lanes reach the hub. The runner and the connector use the connector gateway. MCP agents use the MCP gateway.

### Figure 2: Deployment on one host

&#91;embedded content: deployment view, one host and two networks\]

Only `caddy` and `livekit` publish ports. The `runner` is on the network `app` and cannot reach the database.

### Figure 3: Data relations

&#91;embedded content: data relations, 11 tables\]

Each arrow runs from a child table to the table that it references. Section 6.2 lists all foreign keys.

### Figure 4: Adapter classes

&#91;embedded content: class diagram, adapter side\]

The Claude Code adapter and the OpenCode adapter implement the same interface. Both use the same policy engine, and their events go to the sequencer.

### Figure 5: Event ingest

&#91;embedded content: sequence, event ingest\]

The hub stores a batch, then it sends the `ack` to the producer and the event to each subscribed dashboard.

### Figure 6: Approval flow

&#91;embedded content: sequence, approval flow\]

The hub accepts the first decision only. If no decision arrives in 10 minutes, the hub sets the approval to `expired` and sends `denied`.

### Figure 7: States

&#91;embedded content: state machines, agent and task\]

The hub changes a state only when it stores the event that the figure shows on the arrow.

### Figure 8: Voice call

&#91;embedded content: sequence, voice call\]

The operator hears an acknowledgement from the system part first. The operator hears the agent reply when the agent sends its `message.final` event.
