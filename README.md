# Agent Hub

Agent Hub is a web system that connects one organization to many software agents. An operator uses a dashboard to see what each agent does, sends tasks and messages, talks to agents by voice, and approves or denies risky actions.

## What it does

Agent Hub hosts adapters that control software agents. Each adapter converts an agent's output into events that the hub can display and act on. The system supports three kinds of agent:

- Claude Code agents
- OpenCode agents
- Any other agent that can call an MCP server

Agents connect through one of three lanes. Each lane is a separate path from the agent to the hub.

## Repository layout

| Path | Purpose |
|------|---------|
| `docs/spec/` | System Design Document (the source of truth). Read one section with `scripts/spec <chapter>.<section>`. |
| `docs/source/` | SDD source file. Do not read directly. |
| `tasks/` | Task files. Each task has a goal, steps, and an acceptance list. |
| `spikes/` | Spike verification code. Its own `package.json`. Do not edit product code here. |
| `services/` | Voice service source: `stt` (speech-to-text) and `tts` (text-to-speech). |
| `scripts/spec` | Print one spec section or chapter. |
| `scripts/verify` | Run typecheck, lint, and tests. |
| `STATE.md` | Current task status, decisions, spec deviations, and blockers. |
| `AGENTS.md` | Rules for the coding agent working on this repository. |

## How to work

1. Read `STATE.md`, then the active task file in `tasks/`. Read nothing else first.
2. Read the spec by section: `scripts/spec 9.3` prints one section, `scripts/spec 9` prints one chapter. Never read `docs/source/`. Never read all of `docs/spec/`.
3. Search before you read. Use grep with a narrow pattern, then read only the matching lines.
4. Run checks with `scripts/verify`. Keep output under 40 lines.
5. Do not leave watchers or dev servers running. Stop them when the step is done.
6. Work in small steps. After each green step, run `scripts/verify`, then commit: `git commit -m "<task>: <step>"`.
7. When the acceptance list of the task file is met, stop. Do not start the next task.

## Build rules

- Production code only. No mocks, stubs, TODO markers, fake data, or placeholder values in `src`. Test doubles live only in test folders and implement the real interfaces.
- The wire formats are chapters 7, 8, and 9 of the spec. The zod schemas in `packages/shared` are their only code definition. Do not change a contract silently. If the spec is wrong or has a gap, make the smallest addition, add a line under "Spec deviations" in `STATE.md` (what, why, exact spec text change), and continue.
- TypeScript strict. No `any` without a comment that explains why. Validate every external input with zod.
- Never log or store a secret (tokens, passwords, API keys). Never commit `.env`.
- SQL only with parameters. Migrations are forward-only files. Never edit an applied migration.
- Add a dependency that the spec does not name only if a task needs it, and note it in `STATE.md`.
- Tests use real services: a local PostgreSQL (see docs/LOCAL.md). Use real Claude Code and OpenCode only in tasks that say so. They cost money: keep prompts tiny and set a low `maxTurns`.
- Write docs and error messages in short, plain sentences (ASD-STE100 Simplified Technical English).

## Commands

| Command | Meaning |
|---------|---------|
| `/start <task>` | Start or resume a task file |
| `/verify` | Run all checks |
| `/finish <task>` | Close a task with evidence |
| `/checkpoint <message>` | Save `STATE.md` and commit |
| `/review` | Review the last commit |

## Tasks

| Task | Name | Status |
|------|------|--------|
| S0 | Spike: verify SDK calls | done |
| M0 | Foundation | todo |
| M1 | Contracts and auth | todo |
| M2 | Event pipeline | todo |
| M3 | Commands and tasks | todo |
| M4 | Dashboard | todo |
| M5 | Claude Code adapter and runner | todo |
| M6 | Approvals and policy | todo |
| M7 | OpenCode adapter | todo |
| M8 | MCP gateway | todo |
| M9 | Voice | todo |
| M10 | Hardening and release acceptance | todo |

## License

Private. One installation serves one organization. The system does not train models, bill customers, or share data between installations.
