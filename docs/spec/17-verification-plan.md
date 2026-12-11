## 17 Verification plan

### 17.1 Test levels

| Level | Scope | Tools | Runs |
| --- | --- | --- | --- |
| Unit | Sequencer, policy evaluation, coalescing, token hashing, state transitions | Vitest | Each commit |
| Contract | Each adapter mapping and each zod schema, with event streams recorded from the real Claude Code and OpenCode agents. The recordings are in `packages/shared/fixtures`. | Vitest | Each commit |
| Integration | The real hub, a PostgreSQL service container, a real connector, one real Claude Code agent, and one real OpenCode agent. Each agent runs a task with the instruction to reply with the word ok. | Vitest and Docker Compose | Each pull request |
| End to end | Login, start a task, see events, approve, deny, interrupt, and call by voice | Playwright | Each pull request |
| Load | 20 connector sessions replay recorded events at 8 events per second each for 30 minutes | A Node script in `load/` | Each release |
| Fault | Stop the hub, stop PostgreSQL, and cut the connector network for 60 seconds with `iptables` | A shell script in `chaos/` | Each release |
| Security | The access matrix in section 17.3, a dependency audit with `pnpm audit`, and a scan of the images | Vitest and Trivy | Each pull request |
| Accessibility | Each dashboard page, with axe-core | Playwright | Each pull request |

The API key of the integration tests has a spend limit set in the Anthropic console. The tests use a dedicated workspace directory and the policy `allow` for the tool `Read` only.

### 17.2 Acceptance

| Requirement | Test | Pass condition |
| --- | --- | --- |
| FR-01, FR-02 | End to end | The agent card and the event stream show a task from start to finish. |
| FR-03, FR-04, FR-05 | End to end, integration | The hub receives a result for each command in 10 seconds. The task changes state as section 11.2 requires. |
| FR-06, FR-07 | Integration | A tool call that policy marks as `ask` waits. A decision after 10 minutes is refused with 409. |
| FR-08, NFR-06 | End to end | The p95 of `agenthub_voice_turn_seconds` is 2.5 seconds or less in 50 test utterances. |
| FR-09, FR-10 | Integration | The real Claude Code and OpenCode agents complete a task through Lane A. |
| FR-11 | Fault | After a 60-second network cut, the dashboard shows all events once and in order. |
| FR-12 | Integration | A real MCP client calls all six tools. |
| FR-13, FR-14 | Unit, integration | The retention jobs delete only rows past the limit. |
| FR-16 | End to end | The dashboard shows no gap after the browser goes offline for 30 seconds. |
| FR-17 | Security | The access matrix passes. |
| NFR-01, NFR-05 | Load | The p95 of `agenthub_event_fanout_seconds` is 0.5 seconds or less at 200 events per second. No event is lost. |
| NFR-03, NFR-04 | Fault | The hub is available again in 60 seconds after a restart. A restore from a backup takes 60 minutes or less. |
| NFR-07 | Security | A scan of the logs after the test run finds no token, password, or API key. |
| NFR-10 | Accessibility | axe-core reports no serious or critical issue. |

### 17.3 Access matrix

| Action | Viewer | Operator | Admin | Agent credential |
| --- | --- | --- | --- | --- |
| Read agents and events | Yes | Yes | Yes | No |
| Start task, send message, interrupt | No | Yes | Yes | No |
| Decide an approval | No | Yes | Yes | No |
| Create or revoke a credential | No | No | Yes | No |
| Change policy | No | No | Yes | No |
| Send events for its own agent | No | No | No | Yes |
| Send events for another agent | No | No | No | No |

The security test sends each action with each identity. It checks that the HTTP status is 403 or 401 where the table shows No.

