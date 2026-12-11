# S0 spike results

Verifies that the SDK calls in the spec are real. One short session, spike only — no product code.
Work is in `spikes/` (its own package.json). `docs/spec/` was not edited.

## Method

Each spec call was attempted against a real service. A row is "verified" only when the call was
actually made and the signature/event name observed. Anything that could not be run (missing key,
missing CLI, network) is marked "not verified" and is listed as a spec deviation in STATE.md.

## Results

| # | Call (spec section) | Verified signature / event name | Differs from spec (yes/no) |
|---|---------------------|---------------------------------|----------------------------|
| 1 | Claude Agent SDK `query()` streaming input mode; `interrupt()`; `resume` with session id (10.2) | not verified — ANTHROPIC_API_KEY is empty, skipped per task | no — skipped, not verified |
| 2 | OpenCode: `createOpencodeClient`, `session.create`, `session.prompt`, `event.subscribe`, `session.abort`, permission response `postSessionIdPermissionsPermissionId`; health endpoint `/api/health` (10.3) | server starts (`opencode serve --hostname 127.0.0.1 --port PORT`) and prints a password; `/api/health` returns a JSON API response (`UnauthorizedError`) — real API route confirmed. SDK method names confirmed from installed `@opencode-ai/sdk` 1.19.6 types. Session/prompt/subscribe/abort/permission calls NOT exercised: server returns HTTP 401 `UnauthorizedError` for every `Authorization` format tried with the printed/set password, so the password-in-header flow does not authenticate. | yes — spec says the client sends the server password in the `Authorization` header and the flow works; real server rejects it with 401, so authenticated calls could not be verified |
| 3 | MCP: Streamable HTTP server with bearer auth, one `wait_five_seconds` tool; `claude mcp add --transport http` (9.4 task step) | server started with `@modelcontextprotocol/sdk` 1.32.2 (`McpServer.registerTool`, `StreamableHTTPServerTransport`). `claude mcp add --transport http spike-mcp http://127.0.0.1:41102/mcp --header "Authorization: Bearer ..."` registered it in Claude Code config. Real SDK client called `tools/list` → `[wait_five_seconds]` and `tools/call wait_five_seconds` → `{content:[{type:'text',text:'ok'}]}` in 5043 ms (~5 s). MCP methods exercised: `initialize`, `tools/list`, `tools/call`. No server→client notifications observed. | no — matches the task's simplified MCP verification (Streamable HTTP + bearer auth + one 5 s tool); full 6-tool hub gateway is spec 9.4 product code (M8), not this spike |
| 4 | Voice: `services/stt` + `services/tts` from spec 14.6 (Dockerfile + main.py), build images, call each with a sample, record latency (13.1 / 14.6) | Files created exactly as spec 14.6 (`services/stt/{Dockerfile,main.py}`, `services/tts/{Dockerfile,main.py}`); both `main.py` parse cleanly. STT: `POST /v1/transcribe` (faster-whisper `small.en` CPU) → `{text}`; `GET /healthz`. TTS: `POST /v1/synthesize` {text} → WAV (piper `en_US-lessac-medium`); `GET /healthz`. Docker build + runtime call + latency NOT performed: Docker daemon unreachable (`Head ...pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`), so runtime behavior is unverified rather than differing. | no — files match spec 14.6 exactly; runtime build/call/latency unverifiable in this environment (no Docker daemon), not a spec difference |
