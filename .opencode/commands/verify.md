---
description: Run all checks with small output
---
Result of scripts/verify:

!`scripts/verify`

If every line says PASS, reply with the single word "verified" and do nothing else.
If a line says FAIL, fix the cause in the code (do not weaken or delete tests), run scripts/verify again, and repeat at most 3 times.
If it still fails, write the blocker in STATE.md under "Blocked" and stop.
