# M6 Approvals and policy

Read: scripts/spec 11.4 ; 11.5 ; 9.1 ; 9.3 ; 12.1

Known spec gaps (record in STATE.md under "Spec deviations" and keep the spec text in docs/spec updated):
- Section 9.3 has no frame for the connector to ask for an approval and none for the hub to send the policy list.
  Add `approval_request` (connector to hub) and `policies` (hub to connector) with zod schemas in packages/shared.

Build: approval logic exactly as 11.4 (atomic UPDATE ... WHERE state = 'pending'; expiry job every 5 s; expire all pending approvals at hub start);
PolicyEngine in packages/shared (11.5); REST endpoints; approval.* events; audit rows; the approval queue drawer in the dashboard (docs/ui-brief.md).
Use env AH_APPROVAL_TTL_SECONDS only to shorten the TTL in tests.

Acceptance (real Claude Code agent):
- A Bash call waits for a decision. Approve runs it. Deny blocks it. No decision before expiry gives expired and denied.
- Two operators decide at once: one gets 200 and one gets 409.
- Hub restart with a pending approval: it becomes expired and the agent receives denied.
- A viewer cannot decide. scripts/verify PASS.
