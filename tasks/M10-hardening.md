# M10 Hardening, operations and release acceptance

Read: scripts/spec 14 ; 15 ; 16 ; 17 ; 18

Known spec gap (record in STATE.md): /internal/alerts and the dashboard alert message (15.4) are not in the 9.x tables.
Implement them as chapter 15 describes (bearer INTERNAL_TOKEN, WebSocket message with t = alert).

Build and finish: Caddyfile and caddy image exactly as 14.7 (check that the dashboard works under the CSP); prometheus, alertmanager and grafana services and files (14.7);
the alert banner; the backup service and a restore test; all scheduled jobs (11.7); all limits (11.6); a log redaction test;
an image scan (Trivy) in CI; load/ and chaos/ scripts from 17.1.
Run the acceptance matrix (17.2) and the access matrix (17.3). Write docs/acceptance-report.md: one row per requirement with pass or fail, the command and the evidence.
Walk every procedure of chapter 18 on a clean compose project and fix the code or the spec until each step works as written.

Acceptance: every row of 17.2 passes; docs/acceptance-report.md is committed; scripts/verify PASS; tag v1.0.0.
