# STATE

The agent updates this file at the end of every task. Keep it under 60 lines.

## Tasks
| Task | Name | Status |
|---|---|---|
| S0 | Spike: verify SDK calls | todo |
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

## Current
none

## Decisions
none

## Spec deviations
- OpenCode adapter (spec 10.3): spec says the client sends the server password in the `Authorization` header and the authenticated flow (create session, send prompt, subscribe to events, abort, answer permission request) works. In testing against `opencode serve` 2.4.4, the server returned HTTP 401 `UnauthorizedError` for every `Authorization` format tried with the printed/set server password, so authenticated calls could not be exercised.
  - Exact spec text change: item 3 ("The client sends the server password in the `Authorization` header.") and item 6 (permission response call) need to be clarified to state that authentication must be confirmed against the running `opencode` CLI version; the password-in-header flow alone is not sufficient as written.

## Blocked
none
