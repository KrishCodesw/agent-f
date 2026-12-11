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

