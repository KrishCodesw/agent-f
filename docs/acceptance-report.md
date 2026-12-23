# Agent Hub M10 Acceptance Report

Generated during M10 hardening. One row per requirement from spec section 17.2
(acceptance matrix), with pass/fail/blocked status, the command used, and the
evidence. The full dependency audit, typecheck, lint, build,
and focused adapter/voice tests pass. Full verification remains blocked by
local PostgreSQL authentication; see the results below.

Docker Desktop's Linux engine is not accessible in this environment
(`deferred: docker`), so acceptance that requires a live compose stack, real
Claude Code/OpenCode agents, LiveKit, STT/TTS, iptables, or Trivy image scans
is blocked and deferred to the release pipeline. See STATE.md.

| Requirement | Test level | Status | Command | Evidence |
|---|---|---|---|---|
| FR-01, FR-02 | End to end | blocked | `playwright test` | Needs live compose stack + real agents; not available here. |
| FR-03, FR-04, FR-05 | End to end, integration | blocked | `playwright test` / vitest | Needs live agents + command round-trip timing; not available here. |
| FR-06, FR-07 | Integration | blocked | vitest | Needs a real agent policy `ask` flow + 10-minute expiry clock; not available here. |
| FR-08, NFR-06 | End to end | blocked | 50 voice utterances | Needs LiveKit + STT + TTS services; not available here. |
| FR-09, FR-10 | Integration | blocked | vitest + compose | Needs real Claude Code + OpenCode agents; not available here. |
| FR-11 | Fault | blocked | `chaos/chaos.sh` | Needs iptables + docker compose; not available here. |
| FR-12 | Integration | blocked | Official MCP client | Needs a live MCP server + real client; not available here. |
| FR-13, FR-14 | Unit, integration | blocked | vitest | Retention jobs implemented (`startAuditRetention`, `startEventRetention`) but need a live stack to verify row deletion; not available here. |
| FR-16 | End to end | blocked | `playwright test` | Needs live stack + 30s browser offline; not available here. |
| FR-17 | Security | blocked | access matrix (17.3) | Needs live stack + each identity/action; not available here. |
| NFR-01, NFR-05 | Load | blocked | `load/load.ts` | Needs 20 sessions + live stack; not available here. |
| NFR-03, NFR-04 | Fault | blocked | `chaos/chaos.sh` / restore | Needs docker compose restart + backup restore timing; not available here. |
| NFR-07 | Security | pass | `pnpm --filter @agent-hub/hub exec vitest run test/log-redaction.integration.test.ts` | 2 tests pass: raw password, session cookie, Authorization token, and configured secrets never appear in captured log output. |
| NFR-10 | Accessibility | blocked | Playwright + axe-core | Needs live dashboard + axe-core; not available here. |

## Verifiable results in this environment

Latest independent checks:
- `corepack pnpm -s run typecheck` — PASS.
- `corepack pnpm -s run lint` — PASS.
- `corepack pnpm -s run build` — PASS.
- `corepack pnpm audit` — PASS; no known vulnerabilities after updating `ws` to 8.23.4, `node-pg-migrate` to 9.0.1, and Vitest to 4.1.12.
- Focused OpenCode adapter and voice gateway tests — PASS (8 tests on Vitest 4).
- `scripts/verify` — FAIL at test: PostgreSQL rejects the configured `agenthub` credentials. The test run reported 37 passed, 45 skipped, and 1 failed; 10 test files could not complete setup. Database integration tests are not verified.

An earlier `scripts/verify` run passed before `.env` was created, when database integration tests were skipped. That result does not verify the database-backed tests.

M10 additions committed:
- `packages/hub/test/alerts.integration.test.ts` — 3 tests pass: `POST /internal/alerts` writes `alert.firing`/`alert.resolved` audit rows, rejects missing bearer token (401), rejects invalid body (400).
- `packages/hub/test/rate-limit.integration.test.ts` — 1 test passes: 60 REST requests/minute per operator allowed, then 429.
- `packages/hub/test/log-redaction.integration.test.ts` — 2 tests pass (NFR-07).

Code changes (committed):
- `packages/hub/src/alerts.ts` — `AlertsManager` (firing/resolved alerts, subscribers).
- `packages/hub/src/routes.ts` — `POST /internal/alerts` (bearer `INTERNAL_TOKEN`), `t = "alert"` dashboard frame, REST rate limit (60/min per operator → 429), audit retention + credential expiry job wiring, `credentialsByAgent` socket registry.
- `packages/hub/src/server.ts` — registers `/internal/alerts`, dashboard alert subscription, starts `startAuditRetention` + `startCredentialExpiry`, stops them on shutdown.
- `packages/hub/src/jobs.ts` — `startAuditRetention` (daily 03:30 UTC, audit rows > 365 days), `startCredentialExpiry` (hourly, closes sockets with revoked/expired credentials).
- `packages/hub/src/dashboard.ts` — broadcasts current firing alerts on hello and on change.
- `packages/hub/src/websockets.ts` — tracks `credentialsByAgent`, removes on disconnect.
- `packages/shared/src/schemas.ts` — `DashboardAlertSchema` (`t = "alert"`) added to `DashboardFrameSchema`.
- `packages/web/src/App.tsx` — alert banner renders firing alerts.
- `compose.yaml` — full spec 14.5 stack (all services, networks, volumes).
- `deploy/{livekit,prometheus,alerts,alertmanager,grafana-datasource}.yml` — spec 14.7.
- `deploy/Caddyfile` — spec 14.7 (unchanged; `/internal` and `/metrics` blocked, CSP header).
- `.github/workflows/ci.yml` — Trivy image scan job added.
- `load/load.ts` — 20-session load script (spec 17.1 Load).
- `chaos/chaos.sh` — fault-injection script (spec 17.1 Fault).

Deferred (Docker unavailable in this environment):
- Live compose stack walkthrough (chapter 18 procedures).
- End-to-end / fault / load acceptance (17.2).
- Trivy image scan run (CI job added but not executed here).
- Tag `v1.0.0` — to be applied once the live acceptance matrix passes.
