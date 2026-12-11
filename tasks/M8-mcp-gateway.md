# M8 MCP gateway (Lane C)

Read: scripts/spec 9.4 ; 10.5 ; 11.3 ; 11.6 ; 12.2

Build /mcp (Streamable HTTP) with @modelcontextprotocol/sdk: bearer auth with ahm_ credentials bound to one agent; the six tools from 9.4 with zod input schemas;
the event mapping in 9.4; the operator message queue (messages.delivered_at); request_approval blocks up to 10 minutes and is resolved by the approval flow;
the 120 s presence rule; the limit of 30 calls per second.

Acceptance: a real MCP client (Claude Code with `claude mcp add --transport http`) calls all six tools; the agent goes offline after 120 s without calls;
a revoked credential closes the session within 5 seconds. scripts/verify PASS.
