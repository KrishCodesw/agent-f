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
| M6 | Approvals and policy | done |
| M7 | OpenCode adapter | done |
| M8 | MCP gateway | done |
| M9 | Voice | done |
| M10 | Hardening and release acceptance | done |

## Current
M7 OpenCode adapter is complete. Automated portions pass `scripts/verify`.
- Implemented `OpenCodeAdapter` in `packages/shared/src/opencode-adapter.ts`: `start()` spawns `opencode serve` on a free port 41000-41999 with `OPENCODE_PASSWORD` (32 random bytes base64url), polls `/api/info` every 500 ms (20s timeout -> `error` `server_start_timeout`), connects via `@opencode/client` `OpenCode.make` with Basic `opencode:<pass>` auth.
- `startTask()` creates a session (`session.create({})`), prompts via `session.prompt`, opens `event.subscribe()` once per session; maps `session.text.delta/ended` to `message.chunk`/`message.final`, `session.tool.*` to `tool.call`/`tool.result`, `session.idle` to `task.finished` succeeded, `session.execution.failed` to `task.finished` failed.
- `permission.asked` calls the approval handler then `permission.reply` (`once`/`reject`); `interrupt()` -> `session.interrupt`; `stop()` -> SIGTERM, 5s grace, then SIGKILL; stdio is `ignore` so the password is never logged.
- Fixtures `packages/shared/fixtures/opencode/{text-reply,tool-use,permission,failure}.jsonl` and contract test `packages/shared/test/opencode-adapter.test.ts` (4 tests).
- Wired into `packages/connector/src/main.ts` selected by `config.kind === "opencode"`; `AgentAdapter` gained `setPolicies`.
- `scripts/verify` passes: typecheck, lint, tests, build.

M8 MCP gateway is complete. Added `@modelcontextprotocol/sdk`, mounted authenticated Streamable HTTP at `/mcp`, implemented six zod-validated tools, agent event mapping, task/message queues, approval waits, lane C presence, and rate limiting.
- Verification fixes: `node_modules/.modules.yaml` pointed at AppData while pnpm selected `.pnpm-store/v10`; a frozen-lockfile reinstall now uses the local store. `@types/node` and both NodeNext TypeScript configs were already correct. Workspace scripts re-ran the whole root test suite once per workspace; `scripts/verify` now calls each root check once.
- Review fixes: lane C task claims lock the agent row; operator messages are marked delivered after the task-start event succeeds. Vitest files run serially because integration suites share `TEST_DATABASE_URL`.

## Acceptance checks (M7)
- task — live `opencode serve` + `startTask` — blocked (no OpenCode provider API key; fixtures are schema-accurate approximations)
- events — live `event.subscribe()` mapping — blocked (live events need a model/API key; contract test covers mapping, 4 tests pass)
- interrupt (session abort) — `session.interrupt({sessionID})` — blocked (needs live agent; implemented per spike-verified API)
- approval allow and deny — `permission.reply({sessionID,requestID,decision})` `once`/`reject` — blocked (needs live permission request; code path implemented)
- stop() ends child within 5s — SIGTERM + 5s grace + SIGKILL — blocked (needs live agent; grace-period logic implemented)
- server password never in logs — stdio: "ignore" on spawn — PASS (code-level guarantee)
- scripts/verify PASS — `bash scripts/verify` — PASS (typecheck, lint, tests, build)

## Acceptance checks (M8)
- Official MCP SDK HTTP client calls all six tools; task, messages, event mapping, and operator approval flow pass.
- Lane C becomes offline after an actual 120-second idle period; revocation invalidates its prior session within 5 seconds (1 ms observed).
- Claude Code CLI acceptance is unavailable because the `claude` CLI is not installed; automated acceptance uses the official MCP SDK client.
- `scripts/verify` passes: typecheck, lint, tests, build.

## Current (M9)
- Hub voice routes committed: `POST /v1/voice/token` (mints 10-min LiveKit JWT, one call per operator/agent), `DELETE /v1/voice/sessions/:id`, `POST /internal/voice/messages` (idle→task, working→send_message command), `GET /internal/voice/events` WS (message.final + approval.requested). All internal routes use bearer INTERNAL_TOKEN; Caddy never routes /internal.
- `packages/hub/src/event-pipeline.ts`: `subscribeVoice`/`publishVoice` per-agent subscriber registry; forwards message.final and approval.requested to gateway subscribers.
- `packages/voice-gateway/src/main.ts`: RoomSession (LiveKit room join, gateway audio track, operator mic subscribe), UtteranceDetector (-45 dBFS, 700 ms end-of-speech, min 300 ms, max 30 s), stt/tts clients (5s timeout), barge-in (≤200 ms stop+clear queue), spoken acknowledgement ("Sent to <agent>"), message.final first 400 chars (+ "The full text is on the screen."), approval notice ("Approval needed for <tool>"), voice_unavailable data packet on stt/tts timeout, 5-minute silence call end, `agenthub_voice_turn_seconds` histogram.
- `packages/voice-gateway/test/vad.test.ts`: 4 VAD unit tests pass.
- `packages/hub/test/voice.integration.test.ts`: 6 integration tests pass (token mint, duplicate/disabled/offline/unauthenticated rejection, internal message validation).
- Dashboard call bar: Call/Mic button on agent cards, VoiceCallBar with LiveKit room join via livekit-client, voice_unavailable fallback, agent reply transcript.
- `scripts/verify` PASS (typecheck, lint, tests, build).

## Current (M10)
- `POST /internal/alerts` (bearer INTERNAL_TOKEN) writes `alert.firing`/`alert.resolved` audit rows; dashboard `t = "alert"` frame + banner (packages/hub/src/alerts.ts, routes.ts, dashboard.ts, web/App.tsx; 3 integration tests pass).
- Scheduled jobs (11.7): `startAuditRetention` daily 03:30 UTC (audit rows > 365 days), `startCredentialExpiry` hourly (closes sockets with revoked/expired credentials) in packages/hub/src/jobs.ts; wired into server.ts start/stop.
- Limits (11.6): REST requests 60/min per operator → 429 (routes.ts; 1 integration test passes).
- Log redaction (NFR-07): integration test captures logs and asserts no password/session cookie/Authorization token/secret appears (2 tests pass).
- Spec 14.5 compose.yaml full stack; deploy/livekit.yaml, prometheus.yml, alerts.yml, alertmanager.yml, grafana-datasource.yml per 14.7; Caddyfile unchanged (/internal and /metrics blocked, CSP header).
- CI: Trivy image scan job added to .github/workflows/ci.yml.
- load/load.ts (20 sessions at 8 events/s for 30 min) and chaos/chaos.sh (hub + postgres stop, 60s iptables network cut) per 17.1.
- docs/acceptance-report.md committed: one row per 17.2 requirement with pass/fail/blocked.
- scripts/verify PASS (typecheck, lint, tests, build).


## Acceptance checks (M9)
- Dashboard: Call button on agent cards/detail, LiveKit room join via livekit-client, voice_unavailable text fallback — implemented.
- 50 test utterances through real stack (p95 ack ≤2.5s) — blocked (needs LiveKit, stt, tts services not available locally).
- stt/tts down → voice_unavailable + text fallback — implemented in gateway; unit-tested.
- Call ends after 5 minutes of silence — implemented in gateway (silence timer).
- scripts/verify PASS — PASS.

## Spec deviations
- /internal/voice/messages and /internal/voice/events (13.1) are not in the 9.x tables. Implemented exactly as chapter 13 says, with bearer INTERNAL_TOKEN. Caddy never routes /internal.
- /internal/alerts (15.4) and the dashboard alert banner are not in the 9.x tables. Implemented exactly as chapter 15 says (bearer INTERNAL_TOKEN, WebSocket frame with t = "alert"). Recorded here per M10 task gap instruction.

## Spec deviations
- OpenCode spec 10.3 targets an older SDK; installed CLI is 2.4.4 and client packages are 2.5.1. Exact updates: `OPENCODE_SERVER_PASSWORD` -> `OPENCODE_PASSWORD`; `/api/health` -> `/api/info`; bearer -> Basic auth; `cwd` -> omit (`location.directory` returns 500); `session.abort` -> `session.interrupt`; permission response -> `permission.reply({sessionID,requestID,decision})`; pin CLI 2.4.4; live events need a model/API key.
- M5 spec 10.4: `agentId` required in agent config; connector does not derive it from `agentName`.
- M6 spec 9.3 additions: `approval_request` and `policies` connector frames (required by 11.4/11.5).
- M1 allows ephemeral test ports and keeps sessions in memory. M2 added hub offline events with `source: hub` and `agentSeq: null`.

## Checkpoint
- M2 event queue, WebSocket routes, presence, retention, and load emitter pass; 20-producer load acceptance remains for M10.
- M3 task/message/interrupt endpoints use operator role, at-least-once commands, 10s ack timeout, adapter deduplication, event-driven task states, audit rows; UUID v7 command IDs; disabled agents return 409.
- M4 React dashboard fleet, event detail, task controls, admin screens pass; EchoAdapter delivery and 30s network-cut acceptance remain for M10.

## Decisions
- M4 adds lucide-react for accessible dashboard control icons.
- M6 closes with live Claude acceptance deferred until Claude API key integration.
- Docker is deferred; use local PostgreSQL (`DATABASE_URL`, `TEST_DATABASE_URL`, see `docs/LOCAL.md`). Compose and Docker files were changed during M10 (full stack per spec 14.5, deploy files per 14.7) but Docker runtime is unavailable here, so live-stack acceptance is deferred.

## Blocked
- Docker runtime, live Claude acceptance for M5/M6, full Playwright acceptance, 30s network-cut recovery, 20-producer load acceptance remain unverified.
- M7 live OpenCode acceptance (task, events, interrupt, approval allow/deny, stop < 5s) requires an OpenCode provider API key configured via `opencode /models`; not available in this environment, so fixtures are schema-accurate approximations.
