## 3 Requirements

### 3.1 Functional requirements

| ID | Requirement |
| --- | --- |
| FR-01 | The system must show each registered agent with its state, the time of its last event, and its current task. |
| FR-02 | The system must show a live stream of events for each agent. |
| FR-03 | The operator must be able to start a task on an agent. |
| FR-04 | The operator must be able to send a message to a running agent. |
| FR-05 | The operator must be able to interrupt a running task. |
| FR-06 | The system must ask the operator before an agent runs an action that policy marks as ask. |
| FR-07 | The system must deny an approval that the operator does not decide in 10 minutes. |
| FR-08 | The operator must be able to talk to an agent by voice and hear a spoken reply. |
| FR-09 | The system must start and control Claude Code agents through the Claude Agent SDK (Lane A). |
| FR-10 | The system must start and control OpenCode agents through the OpenCode server and SDK (Lane A). |
| FR-11 | A connector must connect agents on remote machines with an outbound connection only (Lane B). |
| FR-12 | The hub must expose an MCP server. An agent must be able to report status, get tasks, and ask for approval through it (Lane C). |
| FR-13 | The system must keep events for 14 days and must let a client replay events by sequence number. |
| FR-14 | The system must keep an audit log of operator and agent actions for 365 days. |
| FR-15 | An admin must be able to create, rename, disable, and delete agents, and create and revoke credentials. |
| FR-16 | The dashboard must recover missed events after a network break without a page reload. |
| FR-17 | The system must support the roles admin, operator, and viewer. A viewer cannot send commands. |
| FR-18 | The system must show the cost and the duration of each finished task when the agent reports them. |

### 3.2 Non-functional requirements

| ID | Requirement |
| --- | --- |
| NFR-01 | Event latency: the 95th percentile must be 500 ms or less from adapter emit to dashboard render. |
| NFR-02 | Command latency: the 95th percentile must be 300 ms or less from hub receipt to adapter receipt. |
| NFR-03 | Availability: the hub API must be available 99.5 percent of each month. One node is acceptable. |
| NFR-04 | The recovery point objective is 24 hours. The recovery time objective is 1 hour. |
| NFR-05 | The system must handle 50 agents, 5 operators, and 200 events per second at peak without event loss. |
| NFR-06 | Voice: the 95th percentile must be 2.5 seconds or less from the end of operator speech to the start of the agent audio reply. |
| NFR-07 | All external traffic must use TLS 1.2 or later. No secret may appear in a log. |
| NFR-08 | After the hub acknowledges an event, the event must be in durable storage. |
| NFR-09 | The dashboard must work in the current and previous major versions of Chrome, Firefox, Safari, and Edge. |
| NFR-10 | The dashboard must meet WCAG 2.2 level AA. |
| NFR-11 | Each interface must have a versioned schema. Contract tests must run in CI. |
| NFR-12 | The system must store all times in UTC. The dashboard shows local time. |

