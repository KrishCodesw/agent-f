# M5 Claude Code adapter and runner

Read: scripts/spec 10.1 ; 10.2 ; 10.4 ; 12.3 ; 14.5 (runner) ; 17.1 ; docs/spike-results.md

This task needs a real ANTHROPIC_API_KEY in .env. If it is empty, stop and tell me before you write any code. Do not fake it.

Build:
1. ClaudeCodeAdapter exactly as 10.2, with the call shapes verified in docs/spike-results.md.
   Until M6, an `ask` decision is denied with the message approvals_not_enabled.
2. The runner and connector program entry: read agents.d/*.yaml (or --config), one adapter and one socket per agent, SIGHUP reload (10.4).
3. The runner service in compose with the hardening from 12.3.
4. Record real event streams from a real Claude Code run into packages/shared/fixtures/claude-code/*.jsonl
   (a text reply, a tool use, a failure). Add contract tests that feed the fixtures through the mapping.

Acceptance:
- Real run: create a Lane A agent in the dashboard, give it a task ("list the files in the workspace"), see events, cost and duration on task.finished.
- Interrupt works within 5 seconds. After a runner restart the session id is resumed.
- ANTHROPIC_API_KEY exists only in the runner environment.
- scripts/verify PASS.
