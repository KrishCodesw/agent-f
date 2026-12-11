# M7 OpenCode adapter

Read: scripts/spec 10.1 ; 10.3 ; 11.4 ; docs/spike-results.md

Build OpenCodeAdapter as in 10.3, with the exact names verified in the spike. The runner image includes the opencode CLI;
pin the version that you tested in the Dockerfile argument. Record real event streams to packages/shared/fixtures/opencode/ and add contract tests.

Acceptance (real OpenCode agent): task, events, interrupt (session abort), approval allow and deny, stop() ends the child process within 5 seconds,
the server password never appears in logs. scripts/verify PASS.
