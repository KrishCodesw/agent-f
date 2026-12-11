# M0 Foundation

Goal: an empty but real system: monorepo, database, a hub that starts, CI.

Read: scripts/spec 5.3 ; 6 ; 14.2 ; 14.3 ; 14.5 (postgres and hub services only) ; 15.3

Build:
1. pnpm workspace as in 14.3: packages shared, hub, web, connector, voice-gateway. Root tsconfig (strict), Vitest, ESLint, Prettier.
   Every package has the scripts typecheck, lint, test and build (scripts/verify calls them).
2. packages/hub: Fastify 5, pino with redaction (12.4), environment parsing with zod that fails fast,
   GET /healthz, GET /readyz (SELECT 1 in 1 second), metrics on METRICS_PORT with prom-client.
3. Migrations 0001 (6.2), 0002 (10.5), 0003 (12.1), 0004 (11.5 default policies) with node-pg-migrate.
   The hub runs them at start under a PostgreSQL advisory lock (14.5).
4. docker/node.Dockerfile and compose.yaml with postgres and hub only (copy from 14.5, do not invent).
   compose.override.yaml (gitignored) publishes postgres 5432, hub 8080 and 9100 on 127.0.0.1 for local work.
5. .github/workflows/ci.yml: Postgres service, pnpm install --frozen-lockfile, scripts/verify.

Acceptance:
- `docker compose up -d --build` then `curl -fs localhost:8080/readyz` returns 200.
- Migrations run twice without error. Two hubs that start together do not clash (test).
- UPDATE on audit_log is rejected (test).
- scripts/verify PASS. CI is green.
