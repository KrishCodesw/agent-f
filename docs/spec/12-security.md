## 12 Security

### 12.1 Threats and controls

| Asset | Threat | Control |
| --- | --- | --- |
| Operator session | Password guess | Argon2id hashes, mandatory TOTP, lock for 15 minutes after 5 failed logins. |
| Operator session | Cookie theft | The cookie `__Host-ah_session` has the flags HttpOnly, Secure, and SameSite=Strict. The idle timeout is 30 minutes. The absolute timeout is 12 hours. |
| Operator actions | Cross-site request | SameSite=Strict, the `X-CSRF-Token` header, and an Origin check on each WebSocket upgrade. |
| Credentials | Token leak | Only the SHA-256 hash is stored. A credential works for one agent. It expires in 90 days. A revoke closes the socket in 5 seconds. |
| Host and secrets | An agent runs hostile commands | The runner container is hardened (section 12.3). The policy asks the operator before `Bash`, `Write`, and `Edit`. |
| Data in transit | Eavesdropping | Caddy enforces TLS 1.2 or later. Internal services are on a network that has no published ports. |
| Voice | Wrong speech recognition approves an action | Voice cannot approve. Only a click in the dashboard approves. |
| Dashboard | Script in agent output | The dashboard shows agent text as plain text or sanitized Markdown. The Content-Security-Policy blocks inline scripts. |
| Availability | Event flood | The limits in section 11.6. |
| Audit log | Change of past records | A trigger rejects each UPDATE on `audit_log` (migration 0003). |

Run this statement as migration 0003:

```sql
CREATE FUNCTION audit_no_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log rows cannot change';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_no_update();
```

### 12.2 Authentication

1. An operator logs in with email, password, and a TOTP code. The hub hashes passwords with Argon2id (memory 64 MiB, 3 passes, 1 lane).
2. The hub encrypts each TOTP secret with AES-256-GCM. The key is `TOTP_ENC_KEY`.
3. The hub makes a random 256-bit session identifier. It stores only its hash in memory and in a signed cookie. `SESSION_SECRET` signs the cookie.
4. A connector or an MCP agent sends a bearer token. Tokens have the prefix `ahc_` (connector) or `ahm_` (MCP), then 32 random bytes in base64url. The hub compares the SHA-256 hash of the token with `credentials.token_hash` in constant time.
5. The hub writes an audit row for each login, each failed login, each command, each approval decision, and each change to agents, credentials, and policies.

### 12.3 Runner container

The `runner` service in Chapter 14 uses these controls:

- It runs as a user that is not root.
- Its root file system is read-only. The only writable paths are the workspace volume, the state volume, and `/tmp`.
- It drops all Linux capabilities and sets `no-new-privileges`.
- It receives `ANTHROPIC_API_KEY`. It does not receive the database password, `SESSION_SECRET`, or `TOTP_ENC_KEY`.
- It can reach only the hub and the internet. It cannot reach the database, because the database is on a separate network.

### 12.4 Secrets and logs

1. Keep all secrets in `.env`. Set the file mode to 600 and the owner to the deploy user.
2. The logger `pino` removes these fields: `authorization`, `cookie`, `token`, `password`, `apiKey`, and `ANTHROPIC_API_KEY`.
3. The hub never writes a credential token to the database, the logs, or the audit log. It shows the token one time in the response to the create call.

