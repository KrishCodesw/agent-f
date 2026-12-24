# STATE

Keep this file under 60 lines. Replace old progress notes instead of appending.

## Tasks
| Task | Name | Status |
|---|---|---|
| S0-M9 | Adapters, tasks, approvals, MCP, voice | done |
| M10 | Hardening and release acceptance | in progress |

## Current
Local onboarding work is in progress on top of M10.
- Local Auth mode (`AUTH_MODE=local`, loopback-only, password-only) is implemented and tested (`18f6321`).
- CLI package `@krishthecodesw/agent-hub` 0.1.0 implements start/stop/status/logs/credentials/reset-password/upgrade/reset/doctor and generates local compose/Caddy/LiveKit files.
- Hub writes runner YAML/token files for UI-created agents; connector runner polls its config directory and starts/stops agents.
- Compliance/publishing files exist: SECURITY, CONTRIBUTING (DCO), CLA, CHANGELOG, generated THIRD_PARTY_NOTICES, image licenses/labels, release workflow (GHCR multi-arch, SBOM, provenance, cosign, Trivy, npm trusted publish).
- Local PostgreSQL works. Typecheck, lint, and focused tests pass. Full `scripts/verify` still needs a clean run.
- Docker Desktop is enabled. Local compose stack build/test is in progress.

## Blocked acceptance
- npm and GHCR publishing need registry credentials; pipeline is ready but not run.
- Local Docker stack end-to-end check (login, UI-managed agent, text prompt, voice call) is not complete.
- Full Docker compose production procedures, restore timing, access matrix, load and chaos checks are not verified.
- Claude/OpenCode live acceptance needs provider credentials and the runner image CLI. Playwright/accessibility remains unverified.
- Tag `v0.1.0` only after the local stack passes; apply `v1.0.0` only after every 17.2 requirement passes.

## Spec deviations
- `/internal/voice/messages` and `/internal/voice/events` follow chapter 13; absent from 9.x tables; use `INTERNAL_TOKEN`.
- `/internal/alerts` and dashboard alert frame follow 15.4; absent from 9.x tables.
- OpenCode 10.3 details updated for CLI 2.4.4/client 2.5.1: `OPENCODE_PASSWORD`, `/api/info`, Basic auth, no `cwd`, `session.interrupt`, `permission.reply`.
- M5 requires `agentId`; M6 adds `approval_request` and `policies`; M1 uses ephemeral test ports/in-memory sessions; M2 adds hub offline events.
- Local mode adds `AUTH_MODE=local`, `LOCAL_ADMIN_EMAIL`, `LOCAL_ADMIN_PASSWORD`, `/v1/auth/mode`, and cookie `ah_session` without `Secure`; config rejects non-loopback `HUB_HOST` when local. Production keeps TOTP and `__Host-ah_session`.
- Hub writes Lane A/B connector configs under `RUNNER_DIR` when set; runner polls `RUNNER_STATE_DIR` every 2s and uses `RUNNER_WORKSPACE_ROOT` and `RUNNER_HUB_URL`.
- Local mode maps LiveKit media UDP to loopback ports 51000-51010 instead of 50000-50010 because Windows Hyper-V reserves 50000-50059. Production keeps 50000-50200.

## Decisions
- Docker Desktop is required for the one-command local flow; local PostgreSQL remains for development and tests.
- Package `@krishthecodesw/agent-hub`; GHCR images `ghcr.io/krishthecodesw/agent-hub-*`; first release `0.1.x` to validate install/upgrade, `1.0.0` after 17.2 acceptance.
- License stays MITNC-1.0 with notices, DCO, and CLA.
