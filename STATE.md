# STATE

Keep this file under 60 lines. Replace old progress notes instead of appending.

## Tasks
| Task | Name | Status |
|---|---|---|
| S0 | SDK spike | done |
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
| M10 | Hardening and release acceptance | in progress |

## Current
M10 code is implemented; release acceptance is incomplete. Typecheck, lint, build, full dependency audit, and 8 focused adapter/voice tests pass. Full verification still fails on PostgreSQL authentication.
- Implemented alerts, dashboard banner, audit retention, credential expiry, REST rate limiting, and log-redaction tests.
- Added compose services, deployment configs, Trivy CI scan, load and chaos scripts, and `docs/acceptance-report.md`.
- Updated `ws` to 8.23.4 in connector, hub, and voice gateway; upgraded `node-pg-migrate` to 9.0.1 and Vitest to 4.1.12. `pnpm audit` reports no known vulnerabilities.
- Compose backup service is present. Live backup restore, compose procedures, and acceptance measurements have not been verified.
- Docker is deferred in this environment. Do not run Docker here; use local PostgreSQL where possible.

## Blocked acceptance
- Live compose, chapter 18 procedures, restore timing, access matrix, load and chaos checks need the Docker-enabled release environment.
- Local PostgreSQL setup did not complete; `scripts/db status` and database integration tests fail with password authentication for `agenthub`. `.env` is local and ignored. Do not commit it.
- Claude/OpenCode live acceptance is blocked: their CLIs are missing and no Anthropic API key is configured. Voice acceptance needs reachable LiveKit, STT, and TTS services.
- Playwright/accessibility and network-cut acceptance remain unverified.
- Apply `v1.0.0` only after every 17.2 requirement passes.

## Spec deviations
- `/internal/voice/messages` and `/internal/voice/events` follow chapter 13; they are absent from the 9.x tables and use `INTERNAL_TOKEN`.
- `/internal/alerts` and dashboard alert frame follow chapter 15.4; they are absent from the 9.x tables.
- OpenCode 10.3 API details were updated for CLI 2.4.4/client 2.5.1: `OPENCODE_PASSWORD`, `/api/info`, Basic auth, no `cwd`, `session.interrupt`, and `permission.reply`.
- M5 requires `agentId`; M6 adds `approval_request` and `policies`; M1 uses ephemeral test ports/in-memory sessions; M2 adds hub offline events.

## Decisions
- Use local PostgreSQL via `scripts/db` and `scripts/dev-hub`; Docker files remain for deployment.
- Claude and OpenCode live acceptance requires provider credentials; do not commit credentials or `.env`.
