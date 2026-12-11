## 19 Design decisions

| Decision | Reason | Cost |
| --- | --- | --- |
| PostgreSQL 16 on one node | It is durable and the load is small (Chapter 4). | No automatic failover. The recovery time is a restore (NFR-04). |
| One event model for all lanes | The dashboard does not depend on the lane. | Each adapter must map the agent output. |
| Connectors open outbound connections only | Agents behind NAT need no open port. | The hub cannot start an agent on a remote machine. |
| The runner is a separate hardened container | An agent that runs shell commands cannot read the database or the hub secrets. | One more container and one more volume. |
| TypeScript in all services except `stt` and `tts` | The schemas and the adapter code are shared. | The Python services have separate contracts. |
| WebSocket for the dashboard | The client sends `lastSeq` and the hub replays missed events. | The hub keeps a queue for each socket. |
| Self-hosted LiveKit | It handles WebRTC for all browsers. | The host needs UDP ports 50000 to 50200. |
| Speech to text by utterance | It is simple and meets the latency budget (section 13.3). | The dashboard shows no partial text while the operator speaks. |
| Voice cannot approve | A wrong recognition must not run a command. | The operator needs one click. |
| Default policy is `ask` | An unknown tool must not run without a decision. | The operator sees more approval requests. |
| API key authentication for Claude Code | A third-party product cannot offer claude.ai login without approval from Anthropic. | The organization pays for usage on the API key. |
| No message bus | The design limit is 200 events per second. | A higher limit needs a different design. |

