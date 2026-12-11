# S0 Spike: verify the external calls (one short session, do this first)

Goal: prove that the SDK calls in the spec are real. Do not build product code.
Work only in spikes/ (its own package.json). Do not edit docs/spec/.

Read: scripts/spec 10.2 ; scripts/spec 10.3 ; scripts/spec 9.4 ; scripts/spec 13.1

Do (one small script each, short output):
1. Claude Agent SDK (@anthropic-ai/claude-agent-sdk): query() in streaming input mode; options cwd, permissionMode, canUseTool
   (allow one call, deny one call), interrupt(), resume with a session id. Print type and subtype of every message, and the fields
   total_cost_usd and duration_ms of the result message. Prompt: reply with the word ok. Low maxTurns. Needs ANTHROPIC_API_KEY from .env.
   If the key is empty, skip this item, write "skipped: no key" in docs/spike-results.md and tell me. Do not fake results.
2. OpenCode: start `opencode serve --hostname 127.0.0.1 --port 41000` with OPENCODE_SERVER_PASSWORD. With @opencode-ai/sdk: create a client with auth,
   create a session, send a prompt, subscribe to events, abort, answer a permission request. Record exact method names, event type names and the health endpoint path.
3. MCP: a Streamable HTTP server with @modelcontextprotocol/sdk, bearer auth, one tool that waits 5 seconds.
   Call it from a real client (`claude mcp add --transport http ...`).
4. Voice services: create services/stt and services/tts from spec section 14.6 (copy the files as written), build both images,
   call each with a short sample, record latency.

Acceptance:
- docs/spike-results.md has a table: call, verified signature or event name, differs from spec (yes/no).
- Every difference is listed in STATE.md under "Spec deviations" with the exact text change the spec needs.
- scripts/verify still passes.
