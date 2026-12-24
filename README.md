# Agent Hub

Agent Hub is an operations platform that connects one organization to many software agents. An operator uses a web dashboard to see what each agent does, sends tasks and messages, talks to agents by voice, and approves or denies risky tool actions.

The system hosts adapters that control software agents. Each adapter converts an agent's output into events that the hub can store, display, and act on. Agents connect through one of three lanes:

- **Lane A** — Claude Code agents, controlled through the hub runner.
- **Lane B** — OpenCode agents, controlled through a standalone connector.
- **Lane C** — Any agent that can call an MCP server, through an authenticated Streamable HTTP endpoint at `/mcp`.

---

## What it does

| Capability   | Description                                                                                                                                                                |
|--------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Agent registry | Create, enable, disable, and delete agents. Assign a kind (`claude_code`, `opencode`, `mcp_generic`) and a lane (`A`, `B`, `C`).                                         |
| Credentials  | Create and revoke per-agent tokens (connector or MCP kind). Shown once at creation.                                                                                        |
| Tasks        | Start, interrupt, and observe tasks. State machine: `queued → running → succeeded/failed/cancelled`.                                                                       |
| Messages     | Send text or voice messages to a running task.                                                                                                                             |
| Approvals    | Policy-driven tool approvals (`allow` / `ask` / `deny`). `ask` waits for an operator decision; decisions after expiry return `409`.                                         |
| Voice        | LiveKit-based voice calls with STT/TTS, barge-in, spoken acknowledgements, and a text fallback when voice services are down.                                               |
| Events       | Append-only event store with WebSocket replay for the dashboard. Resync after disconnect.                                                                                  |
| Observability| Prometheus metrics, alert rules, Alertmanager integration, Grafana datasource, JSON-structured logs with secret redaction.                                                 |
| Backup       | `pg_dump` every 24 hours with 14-day retention.                                                                                                                            |

---

## Repository layout

```
agent-hub/
├── compose.yaml                  # Production Docker Compose stack (M10)
├── .env                          # Installation parameters (mode 600)
├── .env.example                  # Environment variable template
├── package.json                  # Root scripts: typecheck, lint, test, build, verify
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── tsconfig.json
├── tsconfig.build.json
├── vitest.config.ts
├── eslint.config.mjs
├── scripts/
│   ├── verify                    # typecheck, lint, tests, build
│   ├── dev-hub                   # start hub in watch mode
│   ├── db                        # postgres status / psql / reset-test
│   ├── spec <chapter>.<section>  # print one spec section
│   └── lib/env.sh                # load .env
├── deploy/
│   ├── Caddyfile                 # Edge proxy: TLS, CSP, /internal and /metrics blocked
│   ├── livekit.yaml
│   ├── prometheus.yml
│   ├── alerts.yml
│   ├── alertmanager.yml
│   ├── alertmanager.token
│   └── grafana-datasource.yml
├── docker/
│   ├── node.Dockerfile           # hub, runner, connector, voice-gateway
│   └── caddy.Dockerfile          # dashboard + caddy
├── services/
│   ├── stt/                      # faster-whisper speech-to-text
│   └── tts/                      # piper-tts text-to-speech
├── agents.d/                     # one YAML file per Lane A agent
├── load/
│   ├── emit.ts                   # single-session load emitter (M10)
│   └── load.ts                   # 20-session load acceptance script (M10)
├── chaos/
│   └── chaos.sh                  # fault-injection script (M10)
├── packages/
│   ├── shared/                   # zod schemas, adapters, sequencer, policy engine
│   ├── hub/                      # HTTP API, WebSocket, scheduler, migrations
│   ├── connector/                # Lane B agent connector
│   ├── voice-gateway/            # LiveKit room, VAD, STT/TTS, barge-in
│   └── web/                      # React dashboard (Vite, Tailwind, lucide-react)
├── docs/
│   ├── spec/                     # System Design Document (chapters 1-20)
│   ├── source/                   # SDD source (do not read directly)
│   ├── LOCAL.md                  # Local development without Docker
│   ├── spike-results.md
│   ├── ui-brief.md
│   ├── WORKFLOW.md
│   └── acceptance-report.md      # M10 acceptance matrix results
├── tasks/                        # Per-milestone task files (M0-M10)
├── STATE.md                      # Agent task status, decisions, blockers
└── AGENTS.md                     # Rules for the coding agent
```

---

## Packages

| Package              | Name                   | Purpose                                                                           |
|----------------------|------------------------|-----------------------------------------------------------------------------------|
| `packages/hub`       | `@agent-hub/hub`       | HTTP API, WebSocket routes, event pipeline, scheduler, migrations                 |
| `packages/connector` | `@agent-hub/connector` | Lane B agent connector (WebSocket client + sequencer)                             |
| `packages/voice-gateway` | `@agent-hub/voice-gateway` | LiveKit room join, VAD, STT/TTS clients, barge-in                              |
| `packages/web`       | `@agent-hub/web`       | React dashboard (Vite, Tailwind, lucide-react, livekit-client)                    |
| `packages/shared`    | `@agent-hub/shared`    | Zod schemas, adapters, sequencer, policy engine, fixtures                         |

---

## Getting started

### Prerequisites

- Node.js 24 (see `engines` in `package.json`)
- pnpm 10.12.1
- Docker Engine 27+ with Compose plugin (production)
- Docker Desktop (one-command local install)
- PostgreSQL 16 (local development without Docker)

### Option 1: One-command local install (Docker Desktop)

Requires Node.js 24 and Docker Desktop. This mode is for one person on one
machine. It uses password-only login on a loopback address.

```bash
npx @krishthecodesw/agent-hub start
```

The CLI generates and saves secrets in `~/.agent-hub/.env`, starts the stack,
opens the dashboard, and prints the local admin email and password. The login
uses `http://localhost:8080`.

To add an agent, sign in, open Agents, select OpenCode or Claude Code, and
click Add. The hub writes a runner config and token, and the runner starts the
agent. Connect an OpenCode agent, then start a task and send a text message.
Voice uses the local LiveKit, STT, and TTS services.

```bash
npx @krishthecodesw/agent-hub status
npx @krishthecodesw/agent-hub logs
npx @krishthecodesw/agent-hub credentials
npx @krishthecodesw/agent-hub reset-password
npx @krishthecodesw/agent-hub upgrade
npx @krishthecodesw/agent-hub stop
```

From a repository checkout, use `node packages/cli/dist/main.js start --build`
after `corepack pnpm --filter @krishthecodesw/agent-hub build`.

Local mode sets `AUTH_MODE=local`. It refuses to start when `HUB_HOST` is not a
loopback host. Do not expose a local stack to a network. Use production mode
with TOTP for shared or public deployments.

### Option 2: Local development without Docker

Docker is deferred. The database runs on your machine.

```bash
# 1. Install PostgreSQL 16 and start its service
# 2. Set up the databases and write .env
bash use-local-postgres.sh

# 3. Install dependencies
corepack pnpm install --frozen-lockfile

# 4. Run checks (typecheck, lint, tests, build)
bash scripts/verify

# 5. Start the hub in watch mode (runs migrations at start)
bash scripts/dev-hub
```

The hub listens on `http://localhost:8080` and metrics on `:9100`. Verify it is ready:

```bash
curl -fs http://localhost:8080/readyz
```

Useful database commands:

```bash
bash scripts/db status      # server version and tables
bash scripts/db psql        # open psql on the app database
bash scripts/db reset-test  # drop everything in the test database
```

See `docs/LOCAL.md` for the full local development guide.

### Option 3: Production with Docker Compose

```bash
# 1. Copy the environment template
cp .env.example .env
chmod 600 .env

# 2. Fill in the values in .env (see Configuration below)
#    Generate secrets with: openssl rand -base64 32

# 3. Write the Alertmanager token file
set -a; . ./.env; set +a
printf %s "$INTERNAL_TOKEN" > deploy/alertmanager.token
chmod 644 deploy/alertmanager.token

# 4. Create the agents folder
mkdir -p agents.d

# 5. Start the stack
docker compose up -d --build

# 6. Wait until the hub is healthy
docker compose ps

# 7. Create the first administrator
docker compose exec -w /repo/packages/hub hub node dist/cli.js create-admin \
  --email ADMIN_EMAIL

# 8. Open https://HUB_HOST and log in
```

### Configuration (`.env`)

| Variable               | Example                      | Used by                           |
|------------------------|------------------------------|-----------------------------------|
| `HUB_HOST`             | `hub.example.com`            | caddy, hub                        |
| `POSTGRES_USER`        | `agenthub`                   | postgres, hub, backup             |
| `POSTGRES_DB`          | `agenthub`                   | postgres, hub, backup             |
| `POSTGRES_PASSWORD`    | 32 random bytes base64url    | postgres, hub, backup             |
| `SESSION_SECRET`       | 32 random bytes base64       | hub                               |
| `TOTP_ENC_KEY`         | 32 random bytes base64       | hub                               |
| `INTERNAL_TOKEN`       | 32 random bytes base64url    | hub, voice-gateway, alertmanager  |
| `LIVEKIT_API_KEY`      | 16 random chars              | hub, voice-gateway, livekit       |
| `LIVEKIT_API_SECRET`   | 32 random bytes base64url    | hub, voice-gateway, livekit       |
| `ANTHROPIC_API_KEY`    | `sk-ant-...`                 | runner only                       |
| `GRAFANA_ADMIN_PASSWORD`| 24 random chars             | grafana                           |

Generate a secret: `openssl rand -base64 32`

---

## Run instructions

### Development

```bash
# Install
corepack pnpm install --frozen-lockfile

# Typecheck
corepack pnpm run typecheck

# Lint
corepack pnpm run lint

# Tests (requires TEST_DATABASE_URL from .env)
corepack pnpm run test

# Build all packages
corepack pnpm run build

# All checks together
bash scripts/verify

# Start hub in watch mode
bash scripts/dev-hub
```

### Load testing (M10)

Simulates 20 connector sessions replaying recorded events at 8 events/second:

```bash
corepack pnpm --filter @agent-hub/hub exec tsx ../../load/load.ts \
  --url ws://localhost:8080/v1/connector \
  --token-file agents.d/NAME.token \
  --agent-id <uuid> \
  --outbox /state/NAME.outbox.jsonl \
  --sessions 20 --rate 8 --duration-seconds 1800
```

### Fault injection (M10)

Stops the hub, stops PostgreSQL, and cuts the connector network for 60 s:

```bash
bash chaos/chaos.sh
```

---

## API reference

### Authentication

| Endpoint             | Method | Description                                                                |
|----------------------|--------|----------------------------------------------------------------------------|
| `/v1/auth/login`     | POST   | Email + password + TOTP code. Returns session cookie and CSRF token.       |
| `/v1/auth/logout`    | POST   | Clear session cookie.                                                      |
| `/v1/me`             | GET    | Current operator and CSRF token.                                           |

### Agents

| Endpoint                        | Method | Access | Description                                                |
|---------------------------------|--------|--------|------------------------------------------------------------|
| `/v1/agents`                    | GET    | viewer+| List agents with current task.                             |
| `/v1/agents`                    | POST   | admin  | Create an agent.                                           |
| `/v1/agents/:id`                | PATCH  | admin  | Update name / disable.                                     |
| `/v1/agents/:id`                | DELETE | admin  | Delete an agent.                                           |
| `/v1/agents/:id/tasks`          | POST   | operator+| Start a task.                                            |
| `/v1/agents/:id/messages`       | POST   | operator+| Send a message (`via: text` or `voice`).                 |
| `/v1/agents/:id/interrupt`      | POST   | operator+| Interrupt the current task.                                |
| `/v1/agents/:id/credentials`    | GET    | admin  | List credentials.                                          |
| `/v1/agents/:id/credentials`    | POST   | admin  | Create a credential (token shown once).                    |
| `/v1/credentials/:id`           | DELETE | admin  | Revoke a credential.                                       |

### Policies and approvals

| Endpoint                              | Method | Access | Description                              |
|---------------------------------------|--------|--------|------------------------------------------|
| `/v1/policies`                        | GET    | admin  | List policies.                           |
| `/v1/policies`                        | PUT    | admin  | Replace all policies.                    |
| `/v1/approvals`                       | GET    | viewer+| List pending or resolved approvals.      |
| `/v1/approvals/:id/decision`          | POST   | operator+| Approve or deny an approval.           |

### Voice

| Endpoint                          | Method | Access   | Description                            |
|-----------------------------------|--------|----------|----------------------------------------|
| `/v1/voice/token`                 | POST   | operator+| Mint a 10-minute LiveKit token.        |
| `/v1/voice/sessions/:id`          | DELETE | operator+| End a voice call.                      |

### Internal (bearer `INTERNAL_TOKEN`, never routed by Caddy)

| Endpoint                     | Method    | Description                                                              |
|------------------------------|-----------|--------------------------------------------------------------------------|
| `/internal/voice/messages`   | POST      | Gateway sends transcribed text to the hub.                               |
| `/internal/voice/events`     | GET (WS)  | Hub streams `message.final` and `approval.requested` to the gateway.     |
| `/internal/alerts`           | POST      | Alertmanager posts `alert.firing` / `alert.resolved`.                    |

### Observability

| Endpoint   | Description                                                          |
|------------|----------------------------------------------------------------------|
| `/healthz` | Returns `200` when the process runs.                                 |
| `/readyz`  | Returns `200` when `SELECT 1` succeeds in 1 s. Docker health check.  |
| `/metrics` | Prometheus metrics on port `9100`.                                   |

---

## Ports

| Port              | Protocol | Service                            | Public |
|-------------------|----------|------------------------------------|--------|
| 80, 443           | TCP      | caddy                              | Yes    |
| 443               | UDP      | caddy (HTTP/3)                     | Yes    |
| 7881              | TCP      | livekit (ICE over TCP)             | Yes    |
| 50000–50200       | UDP      | livekit (media)                    | Yes    |
| 7880              | TCP      | livekit signaling (via Caddy `/livekit`) | No |
| 8080              | TCP      | hub API                            | No     |
| 9100              | TCP      | hub metrics                        | No     |
| 8090, 9101        | TCP      | voice-gateway API and metrics      | No     |
| 8001, 8002        | TCP      | stt, tts                           | No     |
| 5432              | TCP      | postgres                           | No     |
| 9090, 9093, 3000  | TCP      | prometheus, alertmanager, grafana  | No     |

---

## Access matrix (spec 17.3)

| Action                          | Viewer | Operator | Admin | Agent credential |
|---------------------------------|--------|----------|-------|------------------|
| Read agents and events          | Yes    | Yes      | Yes   | No               |
| Start task, send message, interrupt | No   | Yes      | Yes   | No               |
| Decide an approval              | No     | Yes      | Yes   | No               |
| Create or revoke a credential   | No     | No       | Yes   | No               |
| Change policy                   | No     | No       | Yes   | No               |
| Send events for its own agent   | No     | No       | No    | Yes              |
| Send events for another agent   | No     | No       | No    | No               |

---

## Open source dependencies and documentations

The following open source projects and their documentation are used by Agent Hub:

| Project                        | Purpose                 | Documentation                                         |
|--------------------------------|-------------------------|-------------------------------------------------------|
| [Node.js](https://nodejs.org/)                        | Runtime                | https://nodejs.org/en/docs                            |
| [pnpm](https://pnpm.io/)                              | Package manager        | https://pnpm.io/installation                          |
| [TypeScript](https://www.typescriptlang.org/)         | Language               | https://www.typescriptlang.org/docs                   |
| [Zod](https://zod.dev/)                               | Schema validation      | https://zod.dev                                       |
| [Fastify](https://www.fastify.io/)                    | Hub HTTP framework     | https://www.fastify.io/docs                           |
| [PostgreSQL](https://www.postgresql.org/)             | Database               | https://www.postgresql.org/docs                       |
| [node-pg-migrate](https://github.com/salsita/node-pg-migrate) | Migrations       | https://github.com/salsita/node-pg-migrate            |
| [Vitest](https://vitest.dev/)                         | Testing                | https://vitest.dev/guide                              |
| [ESLint](https://eslint.org/)                         | Linting                | https://eslint.org/docs                               |
| [Prettier](https://prettier.io/)                      | Formatting             | https://prettier.io/docs                              |
| [React](https://react.dev/)                           | Dashboard UI           | https://react.dev                                     |
| [Vite](https://vitejs.dev/)                           | Dashboard build tool   | https://vitejs.dev/guide                              |
| [Tailwind CSS](https://tailwindcss.com/)              | Dashboard styling      | https://tailwindcss.com/docs                          |
| [lucide-react](https://lucide.dev/)                   | Dashboard icons        | https://lucide.dev                                    |
| [livekit-client](https://docs.livekit.io/)            | Voice call client      | https://docs.livekit.io/client/js                     |
| [LiveKit server](https://docs.livekit.io/)            | Voice infrastructure   | https://docs.livekit.io                               |
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/sdk) | MCP server    | https://github.com/modelcontextprotocol/sdk           |
| [prom-client](https://github.com/siimon/prom-client)  | Prometheus metrics     | https://github.com/siimon/prom-client                 |
| [fastify-websocket](https://github.com/fastify/websocket) | WebSocket support | https://github.com/fastify/fastify-websocket          |
| [otplib](https://otplib.js.org/)                      | TOTP authentication    | https://otplib.js.org                                 |
| [argon2](https://github.com/ranisalt/node-argon2)     | Password hashing       | https://github.com/ranisalt/node-argon2               |
| [Caddy](https://caddyserver.com/)                     | Edge proxy / TLS       | https://caddyserver.com/docs                          |
| [Prometheus](https://prometheus.io/)                  | Monitoring             | https://prometheus.io/docs                            |
| [Alertmanager](https://github.com/prometheus/alertmanager) | Alerting        | https://github.com/prometheus/alertmanager            |
| [Grafana](https://grafana.com/)                       | Dashboards             | https://grafana.com/docs                              |
| [faster-whisper](https://github.com/SYSTRAN/faster-whisper) | Speech-to-text | https://github.com/SYSTRAN/faster-whisper             |
| [Piper TTS](https://github.com/rhasspy/piper)         | Text-to-speech         | https://github.com/rhasspy/piper                      |
| [Docker](https://www.docker.com/)                     | Container runtime      | https://docs.docker.com                               |

---

## M10 hardening (release acceptance)

Completed during milestone M10 (tagged `v1.0.0`):

- `POST /internal/alerts` — Alertmanager webhook, writes `alert.firing` / `alert.resolved` audit rows, fans alerts to the dashboard as a `t = "alert"` WebSocket frame.
- Dashboard alert banner — renders firing alerts on the fleet page.
- Scheduled jobs (11.7): audit retention daily at 03:30 UTC (audit rows older than 365 days), credential expiry hourly (closes sockets using revoked/expired credentials).
- REST rate limit (11.6): 60 requests per minute per operator, then `429`.
- Log redaction test (NFR-07): asserts no password, session cookie, Authorization token, or configured secret appears in captured log output.
- Full `compose.yaml` (14.5) and deploy files per 14.7 (`livekit.yaml`, `prometheus.yml`, `alerts.yml`, `alertmanager.yml`, `grafana-datasource.yml`).
- Trivy image scan job added to CI (`.github/workflows/ci.yml`).
- `load/load.ts` — 20-session load acceptance script (17.1).
- `chaos/chaos.sh` — fault-injection script (17.1).
- `docs/acceptance-report.md` — one row per 17.2 requirement with pass/fail/blocked status.

See `docs/acceptance-report.md` for the full acceptance matrix. Live-stack acceptance (end-to-end, fault, load, accessibility) requires Docker and external services (LiveKit, STT, TTS) and is deferred to the release pipeline.

---

## Contributing

This repository is maintained by an automated coding agent. See `AGENTS.md` for the working rules (token discipline, build rules, commit conventions) and `docs/WORKFLOW.md` for the command reference (`/start`, `/verify`, `/finish`, `/checkpoint`, `/review`).

The System Design Document is the source of truth and lives in `docs/spec/`. Read one section with `scripts/spec <chapter>.<section>`. Never read `docs/source/` directly.

---

## License

This project is licensed under the MIT + NO CLAUDE License (MITNC-1.0). See [LICENSE](LICENSE) for the full license terms.

SPDX-License-Identifier: LicenseRef-MITNC-1.0
