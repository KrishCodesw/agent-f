# STATE

The agent updates this file at the end of every task. Keep it under 60 lines.

## Tasks
| Task | Name | Status |
|---|---|---|
| S0 | Spike: verify SDK calls | done |
| M0 | Foundation | done |
| M1 | Contracts and auth | done |
| M2 | Event pipeline | done |
| M3 | Commands and tasks | done |
| M4 | Dashboard | done |
| M5 | Claude Code adapter and runner | done |
| M6 | Approvals and policy | in progress |
| M7 | OpenCode adapter | todo |
| M8 | MCP gateway | todo |
| M9 | Voice | todo |
| M10 | Hardening and release acceptance | todo |

## Current
M5 code is on `main`; M5 live acceptance is blocked by insufficient Anthropic credit. M6 is in progress.
- M5 implements streaming, tool policy, session resume, interrupt, SDK event mapping, runner startup/reload, and fixtures. Compose hardening is deferred to M10 with Docker.
- M6 implements hub-produced approval events, atomic decisions, TTL/restart expiry, acknowledged decision replay, synchronized policy updates, audit rows, REST endpoints, and the approval drawer.
- Targeted M6 policy/schema and PostgreSQL integration checks pass (26 tests). Full `scripts/verify`: lint passes and 56 tests pass; typecheck/build and the Claude adapter suite fail because `js-yaml` and `@anthropic-ai/claude-agent-sdk` are missing from `node_modules`.
- M6 real Claude acceptance remains blocked by the unfunded Anthropic API account.

## Spec deviations
- M5 live acceptance (real run, interrupt timing, session resume) could not be verified: insufficient Anthropic credit; fixtures are schema-accurate approximations, not live recordings.
- M5 spec 10.4: `agentId` is required in agent config; connector does not derive it from `agentName` because the hub assigns the ID.
- M6 spec 9.3 additions: `| Connector to hub | approval_request | request (approvalId, taskId, tool, input, reason, expiresAt) | Ask the operator to decide whether a tool call can run. |` and `| Hub to connector | policies | policies (agentId, toolPattern, decision, priority) | Replace the policies used for tool decisions. Sent on connect and after an admin change. |`. The original table omitted frames required by 11.4 and 11.5.
- OpenCode spec 10.3 targets an older SDK; installed CLI is 2.4.4 and client packages are 2.5.1. Verified local serve: Basic `opencode:${OPENCODE_PASSWORD}` auth; `/api/info`; `session.create({})` works, `location.directory` returns 500; prompt works; interrupt is `session.interrupt`; `permission.reply` requires request IDs prefixed `per`. Events need a configured model/API key.
- OpenCode exact spec updates: `OPENCODE_SERVER_PASSWORD` → `OPENCODE_PASSWORD`; `/api/health` → `/api/info`; bearer → Basic auth; `cwd` → `location.directory` (or omit it due 500); `session.abort` → `session.interrupt`; permission response → `permission.reply({sessionID,requestID,decision})`; pin CLI 2.4.4 and document that live events need a model/API key.
- M1 allows ephemeral test ports and keeps sessions in memory. M2 added hub offline events with `source: hub` and `agentSeq: null`.

## Checkpoint
- M2 event queue, WebSocket routes, presence, retention, and load emitter pass checks; 20-producer load acceptance remains for M10.
- M3 task/message/interrupt endpoints use operator role, at-least-once commands, 10s ack timeout, adapter deduplication, event-driven task states, and audit rows. Command IDs use UUID v7; disabled agents return 409.
- M4 React dashboard has fleet, event detail, task controls, and admin agent/credential/policy/audit screens. Live hub and responsive Fleet checks passed. EchoAdapter delivery and 30s network-cut acceptance remain for M10.

## Decisions
- M4 adds lucide-react for accessible dashboard control icons.
- Docker is deferred; use local PostgreSQL (`DATABASE_URL`, `TEST_DATABASE_URL`, see `docs/LOCAL.md`). Compose and Docker files stay unchanged until M10.
- M7 should spawn `opencode serve` and connect through `@opencode/client`, using the verified auth/health/interrupt calls above.
- M1 uses argon2id, TOTP AES-256-GCM, secure session cookies, CSRF, login lockout, role-checked REST, hashed one-time credentials, audit rows, and `create-admin` TOTP URI.

## Blocked
Docker runtime, live Claude acceptance, full Playwright acceptance, 30s network-cut recovery, and 20-producer load acceptance remain unverified.
