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
