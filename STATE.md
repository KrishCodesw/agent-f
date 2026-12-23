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
M10 code is implemented; release acceptance is incomplete. `scripts/verify` last passed typecheck, lint, tests, and build. Re-run it after changes.
- Implemented alerts, dashboard banner, audit retention, credential expiry, REST rate limiting, and log-redaction tests.
- Added compose services, deployment configs, Trivy CI scan, load and chaos scripts, and `docs/acceptance-report.md`.
- Compose backup service is present. Live backup restore, compose procedures, and acceptance measurements have not been verified.
- Docker is deferred in this environment. Do not run Docker here; use local PostgreSQL where possible.

## Blocked acceptance
- Live compose, chapter 18 procedures, restore timing, access matrix, load and chaos checks need the Docker-enabled release environment.
- Local PostgreSQL setup could not authenticate as the `postgres` superuser. Run `bash use-local-postgres.sh` in an interactive terminal and enter the password there; do not share it. `.env` was generated but the role/databases are not ready yet.
- Claude/OpenCode live acceptance needs their CLIs and provider credentials. Voice acceptance needs LiveKit, STT, and TTS.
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
