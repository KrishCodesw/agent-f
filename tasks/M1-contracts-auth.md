# M1 Contracts and auth

Read: scripts/spec 7 ; 8 ; 9.1 ; 9.2 ; 9.3 ; 12.2 ; 6.3

Build:
1. packages/shared: zod schemas and inferred types for AgentEvent and every payload in 7.2, Command and CommandResult (8),
   dashboard frames (9.2), connector frames (9.3), and the problem+json error body. Add valid and invalid JSON fixtures for each schema.
2. Hub auth (12.2): argon2id (64 MiB, 3 passes, 1 lane); TOTP secrets encrypted with AES-256-GCM and TOTP_ENC_KEY;
   cookie __Host-ah_session (HttpOnly, Secure, SameSite=Strict, 30 min idle, 12 h absolute); X-CSRF-Token; lockout after 5 failures in 15 min.
3. CLI: `create-admin --email` (18.1 step 10): asks for a password, prints the TOTP setup URI.
4. REST from 9.1: auth, /me, agents CRUD, credentials (prefix ahc_ or ahm_, 32 random bytes, SHA-256 hash, shown once, 90 days), roles admin/operator/viewer.
5. Audit rows for every action listed in 12.2 step 5.

Acceptance:
- Vitest integration tests with a real Postgres: every endpoint (happy path), 401 and 403 per the access matrix in 17.3
  (agents, credentials, policies rows), lockout, CSRF failure, token shown once, revoked credential rejected.
- Contract tests: every fixture validates or fails as expected.
- scripts/verify PASS.
