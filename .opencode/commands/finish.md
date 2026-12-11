---
description: Close a task file with evidence (usage: /finish M2)
---
Close tasks/$ARGUMENTS.md.

Result of scripts/verify:

!`scripts/verify`

1. For each item in the Acceptance list of tasks/$ARGUMENTS.md, run its check and write one line: item, command, result. Fix what fails (at most 3 attempts per item).
2. Update STATE.md: set the task status to done, add 3 lines about what changed, and list any spec deviation.
3. Commit: git add -A && git commit -m "$ARGUMENTS: done".
4. Stop. Do not start the next task. Tell me the name of the next task.
