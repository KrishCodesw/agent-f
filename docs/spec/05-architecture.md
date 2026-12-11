## 5 Architecture

### 5.1 Components

| Component | Runs on | Responsibility |
| --- | --- | --- |
| hub | Server | One Node.js process. It hosts the REST API, the dashboard WebSocket gateway, the connector gateway, the MCP gateway, and the scheduler. |
| web | Browser | The dashboard. A React single-page application that Caddy serves as static files. |
| postgres | Server | PostgreSQL 16. It stores all durable data. |
| connector | Remote machine | A Node.js program. It hosts adapters and opens an outbound WebSocket to the hub. |
| voice-gateway | Server | A Node.js service. It joins LiveKit rooms, sends speech to stt, sends text to the hub, and plays tts audio. |
| livekit | Server | The LiveKit SFU. It carries WebRTC audio between the browser and the voice-gateway. |
| stt | Server | A Python service. It converts speech to text with faster-whisper. |
| tts | Server | A Python service. It converts text to speech with Piper. |
| caddy | Server | The reverse proxy. It ends TLS and routes requests. |
| prometheus, grafana | Server | Metrics storage and dashboards. |

The Compose stack also runs a `runner` container. The `runner` container hosts the Lane A adapters. It is a connector that the Compose stack starts. It uses the connector protocol in section 9.3 over the internal network. It holds no database credential and no hub secret. Lane A and Lane B use the same protocol. The difference is who runs the connector. The Compose stack runs it for Lane A. The administrator installs it on the remote machine for Lane B.

### 5.2 Lanes

| Lane | Name | How the agent connects | Use this lane when |
| --- | --- | --- | --- |
| A | Hub drives | The runner container on the hub host starts the agent. The Claude Code adapter calls the Claude Agent SDK. The OpenCode adapter starts `opencode serve` and calls the OpenCode SDK. | The agent runs on the same host as the hub. |
| B | Connector | A connector on the remote machine runs the same adapters. It opens one outbound WebSocket to the hub. | The agent runs on another machine, for example behind NAT. |
| C | MCP | The agent connects to the hub endpoint /mcp and calls the hub tools. | The agent is not Claude Code or OpenCode, or the agent starts itself. |

All three lanes produce the same events (Chapter 7). The dashboard does not know which lane an agent uses.

### 5.3 Technology

| Area | Choice |
| --- | --- |
| Language | TypeScript 5 on Node.js 24 LTS for hub, connector, voice-gateway, and web. Python 3.12 for stt and tts. |
| Package manager | pnpm workspaces with the packages `hub`, `web`, `connector`, `voice-gateway`, and `shared`. |
| HTTP and WebSocket | Fastify 5 with `@fastify/websocket`. |
| Validation | zod. The `shared` package holds every schema. Hub, connector, and web use the same schemas. |
| Database access | node-postgres (`pg`) with plain SQL migrations (`node-pg-migrate`). |
| Claude Code control | `@anthropic-ai/claude-agent-sdk`. It includes a native Claude Code binary. Authentication uses an API key. |
| OpenCode control | `@opencode-ai/sdk` and the `opencode` CLI. |
| MCP | `@modelcontextprotocol/sdk` with the Streamable HTTP transport. |
| Passwords and TOTP | `argon2` and `otpauth`. |
| Real-time audio | LiveKit server, `livekit-server-sdk`, and `@livekit/rtc-node`. |
| Logs and metrics | `pino` and `prom-client`. |
| Dashboard | React, Vite, and Tailwind CSS. |
| Deployment | Docker Compose on one Linux host. |

### 5.4 Design principles

1. One event model. Every lane converts its input to the same event schema.
2. The event log is the source of truth. The dashboard state comes from events.
3. Remote machines connect outward. The hub never opens a connection to a remote machine.
4. Deny by default. An action runs only when policy allows it or the operator approves it.
5. Every message has an identifier. The system drops duplicates and detects gaps.

