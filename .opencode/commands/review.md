---
description: Review the last commit against the task and the contracts
---
Changed files in the last commit:

!`git diff --stat HEAD~1 2>/dev/null | tail -n 30`

Review the last commit against the active task file and the contracts in spec chapters 7, 8 and 9.
Read only the changed files and the spec sections they touch.
Report at most 10 findings, most serious first, each with file:line and a one-line fix.
Do not edit files.
