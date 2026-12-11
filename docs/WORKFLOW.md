# How to work with OpenCode on this repository (and spend fewer tokens)

## The loop
1. `opencode` in the repository root. Connect your provider and pick your strongest model once with /models.
2. `/start S0` (then M0, M1, ... in order). One task file = one session.
3. Let it run. If it asks a question, answer in one line.
4. `/finish <task>` when it says the Acceptance list is met. This runs checks, collects evidence, updates STATE.md and commits.
5. New session (`/new`) for the next task. STATE.md and the task file carry the memory. Never carry the chat.

## Rules that save tokens
- One task per session. Long sessions re-send everything on every turn. Fresh sessions are cheap.
- Mid-task, when the session feels long or the agent repeats itself: `/checkpoint <message>` (cheap model), then `/new`, then `/start <task>` again.
- Never paste the spec or logs into the chat. The agent reads sections by path with `scripts/spec 9.3`.
- Use `/verify`, not raw test commands. Output is cut to 40 lines.
- Use the plan agent (Tab in the TUI) first for the risky tasks: M2, M5, M6, M9. Planning edits nothing and is cheap. Switch back to build for the work.
- Use the strong model for M2, M5, M6, M8, M9, M10. A cheaper model is enough for M0, M1, M3, M4 and for /checkpoint.
- Use /undo for a bad edit. Do not ask the agent to repair its own mess in a long chat.
- Run /review once per task, before /finish. Not after every commit.
- Real agent runs (M5, M6, M7, M8) cost money. Set a spend limit on the API key first. Keep prompts tiny.

## Spec problems
The agent records every gap or error under "Spec deviations" in STATE.md with the exact text change.
After each task, read that list. Fix the Claude Doc, re-export, and run the bootstrap script again with the same target
(it refreshes docs/spec/ and keeps everything else).

## Order
S0 spike, M0 foundation, M1 contracts and auth, M2 event pipeline, M3 commands, M4 dashboard,
M5 Claude Code adapter, M6 approvals, M7 OpenCode adapter, M8 MCP gateway, M9 voice, M10 hardening.
After M3 you can run M4 (dashboard) and M5 (adapter) in two worktrees at the same time.
