# Local development without Docker

Docker is deferred. The database is a PostgreSQL that runs on your machine.
The Docker files (`compose.yaml`, `docker/`, `services/*/Dockerfile`) stay in the repository for milestone M10. Do not use them now.

## One-time setup
1. Install PostgreSQL 16 (13 or newer works). Start its service.
2. From the repository root run: `bash use-local-postgres.sh`
   It creates the role and two databases (`agenthub` and `agenthub_test`) and writes `DATABASE_URL` and `TEST_DATABASE_URL` into `.env`.
   It asks once for the password of the `postgres` superuser.
3. Run `scripts/db status`. It shows the server version and the tables.

## Daily use
| Command | Purpose |
|---|---|
| `scripts/dev-hub` | Start the hub in watch mode. It runs the migrations at start. |
| `scripts/verify` | Typecheck, lint, test, build. It loads `.env`, so the PostgreSQL test runs. |
| `scripts/db status` | Server version and tables of the app database. |
| `scripts/db psql` | Open psql on the app database. |
| `scripts/db reset-test` | Drop everything in the test database. Tests start clean. |

The hub listens on port 8080 and the metrics on 9100. Check it with: `curl -fs localhost:8080/readyz`

## Troubleshooting
| Symptom | Fix |
|---|---|
| `psql not found` | Add the PostgreSQL `bin` folder to PATH. On Windows: `C:\Program Files\PostgreSQL\16\bin`. |
| `Cannot connect as 'postgres'` | The service is not running, or the password is wrong. On Windows open Services and start `postgresql-x64-16`. |
| `password authentication failed for user "agenthub"` | Run `bash use-local-postgres.sh` again. It resets the role password to the one in `.env`. |
| `ECONNREFUSED` in the hub | Wrong host or port in `DATABASE_URL`. The script uses 127.0.0.1 to avoid IPv6 problems with `localhost`. |
| Tests are skipped | `TEST_DATABASE_URL` is empty. Run `scripts/verify`, not `pnpm test` in a shell that has not loaded `.env`. |
| A test fails because of old data | `scripts/db reset-test`, then `scripts/verify`. |

## Rules for the coding agent
- Do not run `docker` or `docker compose`.
- If a task says compose or Docker, skip that item and write `deferred: docker` in STATE.md. Run the same check with local processes when it makes sense.
