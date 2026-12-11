# M4 Dashboard

Read: docs/ui-brief.md ; scripts/spec 9.1 ; 9.2 ; 3.2 ; 14.6 (caddy image)

Build packages/web (Vite, React, Tailwind) as docs/ui-brief.md says.
WebSocket client with resume (lastSeq in memory), reconnect with back-off, and resync handling.
Agent text is plain text or sanitized Markdown (DOMPurify). No inline scripts.
Serve the build from docker/caddy.Dockerfile (14.6). Skip the voice call bar and the approval queue (milestones M6 and M9).

Acceptance:
- Playwright against the real stack (compose, a connector with EchoAdapter): login with TOTP, agent online, start task, watch events,
  send message, interrupt, 30 s network cut with recovery and no gap (FR-16), viewer sees no command controls.
- axe-core: no serious or critical issue on each page (NFR-10).
- scripts/verify PASS.
