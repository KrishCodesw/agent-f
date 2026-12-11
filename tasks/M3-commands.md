# M3 Commands and tasks (hub side)

Read: scripts/spec 8 ; 9.1 ; 11.2 ; 12.2

Build:
1. REST: POST /agents/{id}/tasks, /messages, /interrupt with the roles from 17.3. Return 409 for an offline agent and for agent_busy.
2. Command delivery over the connector socket: at least once; the adapter side ignores a repeated commandId (keeps the last 1,000);
   a result is due in 10 s, otherwise the command is failed and the operator sees an error. Metric agenthub_command_ack_seconds.
3. Task lifecycle in the tasks table: queued, running, succeeded, failed, cancelled, driven by events. Interrupt before start gives cancelled.
4. A test-only adapter: packages/connector/test/EchoAdapter.ts implements AgentAdapter deterministically (status, message chunks, tool call and result, finished).
   It is never imported from src.

Acceptance: integration tests with a real hub, a real connector client and EchoAdapter: start task, message, interrupt, busy, offline,
ack timeout, repeated command ignored, audit rows written. scripts/verify PASS.
