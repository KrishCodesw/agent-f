---
description: Start or resume a task file (usage: /start M2)
---
Work on tasks/$ARGUMENTS.md.

1. Read STATE.md and tasks/$ARGUMENTS.md. Read nothing else yet.
2. Read only the spec sections that the task lists, with scripts/spec <section>.
3. Write a plan of at most 10 bullets. If a bullet needs a decision from me, ask now. Otherwise continue without waiting.
4. Build in small steps. After each step run scripts/verify, then commit with the message "$ARGUMENTS: <step>".
5. When the Acceptance list in the task file is met, stop and tell me to run /finish $ARGUMENTS.

Do not start any other task file.
