---
description: Save a verified checkpoint (usage: /checkpoint short message)
---
Update STATE.md with the active task, completed work, next step, and blockers. Replace outdated notes instead of appending. Keep the entire file under 60 lines.

Run `scripts/verify`. If it fails, fix task-related issues and rerun it; if blocked, record the blocker and stop.

Review `git status --short` and the diff. Stage only files for this checkpoint; never stage `.env`, secrets, or unrelated changes. Review the staged diff, then commit with `$ARGUMENTS` as the message and this trailer:

`Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`

On success, reply with the commit hash. If verification or commit fails, report the failure instead of claiming success.
