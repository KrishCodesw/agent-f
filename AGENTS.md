# Agent Hub: rules for the coding agent

Product: a hub that connects many coding agents to one dashboard.
The full design is in docs/spec/ (chapters of the System Design Document). It is the source of truth.

## How to work (token discipline)
1. Start every session by reading STATE.md, then the active file in tasks/. Read nothing else first.
2. Read the spec by section: `scripts/spec 9.3` prints one section, `scripts/spec 9` prints one chapter.
   Never read docs/source/. Never read all of docs/spec/.
3. Search before you read: grep with a narrow pattern, then read only the matching lines.
4. Run checks with `scripts/verify`. Never print more than 40 lines of command output.
   Add `| tail -n 40` to noisy commands. Keep log output short.
5. Do not leave watchers or dev servers running. Stop them when the step is done.
6. Work in small steps. After each green step run `scripts/verify`, then commit: `git commit -m "<task>: <step>"`.
7. When the Acceptance list of the task file is met, stop. Do not start the next task.

## Build rules
- Production code only. No mocks, stubs, TODO markers, fake data or placeholder values in src.
  Test doubles live only in test folders and implement the real interfaces.
- The wire formats are chapters 7, 8 and 9. The zod schemas in packages/shared are their only code definition.
  Do not change a contract silently. If the spec is wrong or has a gap: make the smallest addition,
  add a line under "Spec deviations" in STATE.md (what, why, exact spec text change), and continue.
- TypeScript strict. No `any` without a comment that explains why. Validate every external input with zod.
- Never log or store a secret (tokens, passwords, API keys). Never commit .env.
- SQL only with parameters. Migrations are forward-only files. Never edit an applied migration.
- Use the repository layout in spec section 14.3 and the technology in section 5.3.
  Add a dependency that the spec does not name only if a task needs it, and note it in STATE.md.
- Tests use real services: a local PostgreSQL (see docs/LOCAL.md). Use real Claude Code and OpenCode only in tasks that say so.
  They cost money: keep prompts tiny and set a low maxTurns.
- Write docs and error messages in short, plain sentences (Simplified Technical English).

## Stop and ask me when
- A task needs a decision that changes a contract, a dependency or the architecture.
- The same failure repeats 3 times.
- A command would spend real money beyond the task, or touch anything outside this repository.

## Commands (type in OpenCode)
/start <task>   start or resume a task file      /verify   run all checks, small output
/finish <task>  close a task with evidence       /checkpoint <message>   save STATE.md and commit
/review         review the last commit

## Docker is deferred
Do not run `docker` or `docker compose`. The database is a local PostgreSQL.
- `DATABASE_URL` and `TEST_DATABASE_URL` are in `.env`. `scripts/verify` and `scripts/dev-hub` load them.
- Run services as local processes (`scripts/dev-hub`). Use `scripts/db` to inspect or reset the databases.
- If a task says "compose" or "docker", skip that item, write `deferred: docker` in STATE.md, and keep going.
  Run the same check with local processes when it makes sense. Keep `compose.yaml` and `docker/` unchanged.
- Details: docs/LOCAL.md
