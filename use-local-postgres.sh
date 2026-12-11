#!/usr/bin/env bash
# use-local-postgres.sh
#
# Switches the Agent Hub repository from Docker to a local PostgreSQL.
# Run it from the repository root (the folder that has STATE.md and packages/):
#
#   bash use-local-postgres.sh            # patch files and set up the databases
#   bash use-local-postgres.sh --skip-db  # patch files only
#   bash use-local-postgres.sh --verify   # also run scripts/verify at the end
#
# What it does:
#   1. Finds psql (PATH, or the usual install folders on Windows, macOS and Linux).
#   2. Creates the role and two databases: agenthub and agenthub_test.
#   3. Writes DATABASE_URL and TEST_DATABASE_URL into .env (creates .env if missing).
#   4. Adds scripts/lib/env.sh, scripts/dev-hub and scripts/db. scripts/verify now loads .env.
#   5. Writes docs/LOCAL.md and tells the coding agent (AGENTS.md, README.md, STATE.md) that Docker is deferred.
#   6. Does NOT delete any Docker file. It does NOT commit. Run it again at any time: it is safe to repeat.
#
# Settings (environment variables, all optional):
#   PGHOST=127.0.0.1  PGPORT=5432
#   PG_SUPERUSER=postgres   superuser used once, to create the role and databases
#   PGPASSWORD=...          password of that superuser (asked for if needed)
set -euo pipefail

SKIP_DB=0
RUN_VERIFY=0
for arg in "$@"; do
  case "$arg" in
    --skip-db) SKIP_DB=1 ;;
    --verify) RUN_VERIFY=1 ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg"; exit 1 ;;
  esac
done

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PG_SUPERUSER="${PG_SUPERUSER:-postgres}"
SU_PASS="${PGPASSWORD:-}"
unset PGPASSWORD

if [[ ! -f package.json || ! -f STATE.md || ! -d packages/hub ]]; then
  echo "Run this script from the repository root (the folder with STATE.md and packages/hub)."
  exit 1
fi
ROOT="$(pwd)"

rnd64url() { openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'; }
rnd64() { openssl rand -base64 32 | tr -d '\n'; }
command -v openssl >/dev/null 2>&1 || { echo "openssl is required (it comes with Git for Windows)."; exit 1; }

# ------------------------------------------------------------ helper files
mkdir -p scripts/lib docs

cat >scripts/lib/env.sh <<'EOF_ENVSH'
#!/usr/bin/env bash
# Source this file (do not run it).
# Loads .env and offers add_pg_to_path, which puts the PostgreSQL client tools on PATH.
__root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [[ -f "$__root/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "$__root/.env"
  set +a
fi

add_pg_to_path() {
  command -v psql >/dev/null 2>&1 && return 0
  local best="" d
  for d in "/c/Program Files/PostgreSQL"/*/bin "/d/Program Files/PostgreSQL"/*/bin \
           /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql@*/bin \
           /usr/local/opt/postgresql@*/bin /opt/homebrew/bin /usr/local/bin; do
    if [[ -x "$d/psql" || -x "$d/psql.exe" ]]; then best="$d"; fi
  done
  [[ -n "$best" ]] && export PATH="$best:$PATH"
  command -v psql >/dev/null 2>&1
}
EOF_ENVSH

cat >scripts/dev-hub <<'EOF_DEVHUB'
#!/usr/bin/env bash
# Start the hub in watch mode with the local PostgreSQL from .env.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/env.sh
: "${DATABASE_URL:?DATABASE_URL is not set. Run use-local-postgres.sh first.}"
export NODE_ENV=development
exec corepack pnpm --filter @agent-hub/hub dev
EOF_DEVHUB

cat >scripts/db <<'EOF_DB'
#!/usr/bin/env bash
# Small helper for the local databases.
#   scripts/db status      show the server version and the tables in the app database
#   scripts/db psql        open psql on the app database
#   scripts/db test-psql   open psql on the test database
#   scripts/db reset-test  drop everything in the test database so tests start clean
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/env.sh
add_pg_to_path || { echo "psql not found. See docs/LOCAL.md"; exit 1; }
: "${DATABASE_URL:?DATABASE_URL is not set. Run use-local-postgres.sh first.}"
case "${1:-}" in
  status) psql "$DATABASE_URL" -X -c 'SHOW server_version' -c '\dt' ;;
  psql) exec psql "$DATABASE_URL" ;;
  test-psql) exec psql "${TEST_DATABASE_URL:?TEST_DATABASE_URL is not set}" ;;
  reset-test) psql "${TEST_DATABASE_URL:?TEST_DATABASE_URL is not set}" -X -v ON_ERROR_STOP=1 -c 'DROP OWNED BY CURRENT_USER' ;;
  *) sed -n '2,6p' "$0"; exit 1 ;;
esac
EOF_DB
chmod +x scripts/dev-hub scripts/db
echo "  write  scripts/lib/env.sh, scripts/dev-hub, scripts/db"

# scripts/verify loads .env (once)
if [[ -f scripts/verify ]] && ! grep -q 'lib/env.sh' scripts/verify; then
  ln="$(grep -n '^cd ' scripts/verify | head -n1 | cut -d: -f1 || true)"
  if [[ -n "$ln" ]]; then
    awk -v n="$ln" '{print} NR==n {print "# load .env (DATABASE_URL, TEST_DATABASE_URL)"; print "source scripts/lib/env.sh"}' scripts/verify >scripts/verify.new
    mv scripts/verify.new scripts/verify
    chmod +x scripts/verify
    echo "  patch  scripts/verify (loads .env)"
  else
    echo "  WARN   scripts/verify has no 'cd' line. Add 'source scripts/lib/env.sh' after your cd line yourself."
  fi
else
  echo "  keep   scripts/verify"
fi

# ------------------------------------------------------------ .env
set_env() { # set_env KEY VALUE  (replace or append)
  local k="$1" v="$2"
  touch .env
  if grep -q "^${k}=" .env; then
    sed -i.bak "s#^${k}=.*#${k}=${v}#" .env && rm -f .env.bak
  else
    printf '%s=%s\n' "$k" "$v" >>.env
  fi
}
get_env() { grep -E "^$1=" .env 2>/dev/null | head -n1 | cut -d= -f2- || true; }
ensure_env() { # ensure_env KEY VALUE  (only when missing or empty)
  [[ -n "$(get_env "$1")" ]] || set_env "$1" "$2"
}

[[ -f .env ]] || { [[ -f .env.example ]] && cp .env.example .env || touch .env; echo "  write  .env"; }
ensure_env HUB_HOST localhost
ensure_env POSTGRES_USER agenthub
ensure_env POSTGRES_DB agenthub
ensure_env POSTGRES_PASSWORD "$(rnd64url)"
ensure_env SESSION_SECRET "$(rnd64)"
ensure_env TOTP_ENC_KEY "$(rnd64)"
ensure_env INTERNAL_TOKEN "$(rnd64url)"
ensure_env LIVEKIT_API_KEY "$(openssl rand -hex 8)"
ensure_env LIVEKIT_API_SECRET "$(rnd64url)"

APP_ROLE="$(get_env POSTGRES_USER)"
APP_DB="$(get_env POSTGRES_DB)"
TEST_DB="${APP_DB}_test"
APP_PASS="$(get_env POSTGRES_PASSWORD)"
ident='^[a-z_][a-z0-9_]*$'
[[ "$APP_ROLE" =~ $ident && "$APP_DB" =~ $ident ]] || { echo "POSTGRES_USER and POSTGRES_DB in .env must be lowercase letters, digits and underscores."; exit 1; }
if [[ ! "$APP_PASS" =~ ^[A-Za-z0-9_-]+$ ]]; then
  APP_PASS="$(rnd64url)"
  set_env POSTGRES_PASSWORD "$APP_PASS"
  echo "  note   POSTGRES_PASSWORD had special characters. A new URL-safe one was written."
fi
set_env DATABASE_URL "postgres://${APP_ROLE}:${APP_PASS}@${PGHOST}:${PGPORT}/${APP_DB}"
set_env TEST_DATABASE_URL "postgres://${APP_ROLE}:${APP_PASS}@${PGHOST}:${PGPORT}/${TEST_DB}"
chmod 600 .env 2>/dev/null || true
echo "  write  .env (DATABASE_URL and TEST_DATABASE_URL set, not committed)"

# .env.example (names only)
if [[ -f .env.example ]]; then
  grep -q '^DATABASE_URL=' .env.example || printf 'DATABASE_URL=\n' >>.env.example
  grep -q '^TEST_DATABASE_URL=' .env.example || printf 'TEST_DATABASE_URL=\n' >>.env.example
fi

# ------------------------------------------------------------ database
if [[ "$SKIP_DB" -eq 0 ]]; then
  # shellcheck disable=SC1091
  source scripts/lib/env.sh
  if ! add_pg_to_path; then
    echo
    echo "psql was not found. Install PostgreSQL 16 (https://www.postgresql.org/download/) and run this script again."
    echo "On Windows the installer also adds psql. If it is installed in a custom folder, add its bin folder to PATH."
    exit 1
  fi
  echo "  found  $(command -v psql)"

  su_psql() { PGPASSWORD="$SU_PASS" psql -X -q -w -h "$PGHOST" -p "$PGPORT" -U "$PG_SUPERUSER" -d postgres -v ON_ERROR_STOP=1 "$@"; }

  if ! su_psql -tAc 'SELECT 1' >/dev/null 2>&1; then
    if [[ -t 0 ]]; then
      read -r -s -p "Password of PostgreSQL user '$PG_SUPERUSER' on $PGHOST:$PGPORT: " SU_PASS
      echo
    fi
    if ! su_psql -tAc 'SELECT 1' >/dev/null 2>&1; then
      echo "Cannot connect as '$PG_SUPERUSER' on $PGHOST:$PGPORT."
      echo "Check that the PostgreSQL service is running, and the user and password."
      echo "Another superuser: PG_SUPERUSER=myname PGPASSWORD=... bash use-local-postgres.sh"
      exit 1
    fi
  fi
  vernum="$(su_psql -tAc 'SHOW server_version_num' | tr -d '[:space:]')"
  ver="$(su_psql -tAc 'SHOW server_version' | awk '{print $1}')"
  [[ "$vernum" -ge 130000 ]] || { echo "PostgreSQL 13 or newer is required (found $ver). The spec uses 16."; exit 1; }

  su_psql -v role="$APP_ROLE" -v pw="$APP_PASS" -v app="$APP_DB" -v test="$TEST_DB" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'role', :'pw')
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'role') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'role', :'pw') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'app', :'role')
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'app') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'test', :'role')
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'test') \gexec
SQL

  # re-read the URLs we just wrote, then prove the app role can log in to both databases
  DATABASE_URL="$(get_env DATABASE_URL)"
  TEST_DATABASE_URL="$(get_env TEST_DATABASE_URL)"
  for url in "$DATABASE_URL" "$TEST_DATABASE_URL"; do
    psql -X -q -tA "$url" -c 'SELECT current_database()' >/dev/null \
      || { echo "The role '$APP_ROLE' cannot log in to ${url##*/}. Check pg_hba.conf allows password login on $PGHOST."; exit 1; }
  done
  echo "  ready  databases $APP_DB and $TEST_DB (PostgreSQL $ver), role $APP_ROLE"
fi

# ------------------------------------------------------------ docs for people and for the agent
cat >docs/LOCAL.md <<'EOF_LOCAL'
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
EOF_LOCAL
echo "  write  docs/LOCAL.md"

# AGENTS.md and README.md
for f in AGENTS.md README.md; do
  [[ -f "$f" ]] || continue
  sed -i.bak 's#PostgreSQL in Docker#a local PostgreSQL (see docs/LOCAL.md)#' "$f"
  sed -i.bak 's#Use `docker compose logs --tail 50 <service>`\.#Keep log output short.#' "$f"
  rm -f "$f.bak"
done
if [[ -f AGENTS.md ]] && ! grep -q '## Docker is deferred' AGENTS.md; then
  cat >>AGENTS.md <<'EOF_AGENTS_DOCKER'

## Docker is deferred
Do not run `docker` or `docker compose`. The database is a local PostgreSQL.
- `DATABASE_URL` and `TEST_DATABASE_URL` are in `.env`. `scripts/verify` and `scripts/dev-hub` load them.
- Run services as local processes (`scripts/dev-hub`). Use `scripts/db` to inspect or reset the databases.
- If a task says "compose" or "docker", skip that item, write `deferred: docker` in STATE.md, and keep going.
  Run the same check with local processes when it makes sense. Keep `compose.yaml` and `docker/` unchanged.
- Details: docs/LOCAL.md
EOF_AGENTS_DOCKER
  echo "  patch  AGENTS.md"
fi

# STATE.md decision line
if [[ -f STATE.md ]] && ! grep -q 'Docker is deferred' STATE.md; then
  awk '{print} /^## Decisions/ && !d {print "- Docker is deferred. Local PostgreSQL is used (DATABASE_URL and TEST_DATABASE_URL in .env, see docs/LOCAL.md). Compose and Docker files stay unchanged until M10."; d=1}' STATE.md >STATE.md.new
  mv STATE.md.new STATE.md
  echo "  patch  STATE.md"
fi

# mark the Docker files as unused (comment only)
for f in compose.yaml docker/node.Dockerfile; do
  [[ -f "$f" ]] || continue
  head -n1 "$f" | grep -q 'Docker is deferred' || { printf '# Not used while Docker is deferred. See docs/LOCAL.md.\n' | cat - "$f" >"$f.new" && mv "$f.new" "$f"; }
done

# ------------------------------------------------------------ optional verify
if [[ "$RUN_VERIFY" -eq 1 ]]; then
  echo
  echo "Running scripts/verify ..."
  scripts/verify || true
fi

cat <<EOF_DONE

Done. Nothing was committed. Next:
  1. scripts/db status                 (shows the server version and tables)
  2. scripts/verify                    (the PostgreSQL test must run now, not skip)
  3. scripts/dev-hub                   (then: curl -fs localhost:8080/readyz)
  4. git checkout -b chore/local-postgres
     git add -A && git commit -m "chore: use local PostgreSQL, defer Docker"
EOF_DONE
