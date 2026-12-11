# Dashboard brief (screens, states, rules)

The spec has no UI chapter. This file is the UI contract for milestone M4.
Audience: an operator who watches many agents. Calm, dense, readable. Light and dark mode follow the system setting.

## Screens
1. Login: email, password, TOTP code. Show the lockout message with the minutes left.
2. Fleet (home): one card per agent. Card: name, kind, lane badge (A, B, C), state pill
   (offline, idle, working, waiting_approval, error), current task title, last event time, cost of the current task.
   Sort: waiting_approval, error, working, idle, offline. Filter by state and lane. Online agents have a Call button (voice).
3. Agent detail: header with state and an Interrupt button. Live event stream, newest at the bottom, auto-scroll,
   pause when the user scrolls up, and a "N new events" jump button. Rows: message text; tool call (name and short input, expandable);
   tool result (ok or failed, preview, expandable); errors with the code. Composer at the bottom: "Start task" when idle,
   "Send message" when working. Disabled with a reason when the agent is offline or the role is viewer.
4. Approval queue: a drawer on every screen with a count badge. Item: agent, tool, input (pretty, truncated, expandable),
   reason, countdown, Approve and Deny. After a decision show who decided. A 409 shows "already decided".
5. Admin (admin role only): Agents (create, rename, disable, delete). Credentials per agent (create shows the token once in a modal
   with a copy button and a warning; revoke). Policies (pattern, decision, priority, scope; save replaces the list). Audit log (filter by actor, action, date; paged).
6. Call bar while a call is active: agent name, timer, mute, end, captions of the last acknowledgement and agent reply.
   States: connecting, live, ended, unavailable (show voice_unavailable and say that text still works).

## Global states
- Connection banner: connecting, reconnecting, resyncing. Never show stale data as live.
- Alert banner: firing alerts from the hub (name, summary), dismissible per session.
- Empty states: no agents (admins get a link to Admin), no events yet.
- API errors show the problem+json title and detail.

## Rules
- Agent output is untrusted. Render plain text or sanitized Markdown. No inline scripts (CSP in spec section 14.7).
- Show local time. The API uses UTC (NFR-12). Relative times update every 30 seconds.
- Accessibility WCAG 2.2 AA (NFR-10): full keyboard use, visible focus, a label on every control, state shown by text and not only by color,
  a live region for new approvals, reduced motion respected.
- 360 px width must work for Fleet, Agent detail and the approval queue. Approving from a phone is a main use.
- Keep dependencies small: React, Tailwind, DOMPurify, a Markdown renderer, the LiveKit client. Add others only with a reason in STATE.md.
