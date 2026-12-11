## 18 Procedures

### 18.1 Install the system

1. Prepare the host as section 14.1 requires.
2. Install Docker Engine and the Compose plugin.
3. Copy the repository to `/opt/agent-hub`.
4. Create the DNS record for `HUB_HOST`. Point it to the public address of the host.
5. Write `.env` with the values in section 14.2. Set its mode to 600.
6. Write the internal token to the Alertmanager file: `set -a; . ./.env; set +a; printf %s "$INTERNAL_TOKEN" > deploy/alertmanager.token; chmod 644 deploy/alertmanager.token`.
7. Create the folder `agents.d`.
8. Start the stack: `docker compose up -d --build`.
9. Wait until `docker compose ps` shows the hub as `healthy`.
10. Create the first administrator: `docker compose exec -w /repo/packages/hub hub node dist/cli.js create-admin --email ADMIN_EMAIL`. The command asks for a password. It prints the TOTP setup URI. Scan it with an authenticator application.
11. Open `https://HUB_HOST` and log in.
12. Open `https://HUB_HOST/grafana/`. Log in as `admin` with `GRAFANA_ADMIN_PASSWORD`. Create the dashboard with the panels in section 15.5.
13. Create an external uptime monitor for `https://HUB_HOST/readyz`. Set the interval to 1 minute. Send its alerts to the administrator.
14. Set a daily job that copies the volume `backups` to storage outside the host (section 14.4).

### 18.2 Add a Lane A agent

1. In the dashboard, open Agents and select New agent. Set the name, the kind (`claude_code` or `opencode`), and the lane `A`.
2. Select Create credential. Copy the token. The dashboard shows it one time.
3. On the host, write the token to `agents.d/NAME.token`. Run `chown 1000:1000 agents.d/NAME.token` and `chmod 600 agents.d/NAME.token`.
4. Write the file `agents.d/NAME.yaml`:

```yaml
hubUrl: ws://hub:8080/v1/connector
tokenFile: /etc/agent-hub/agents.d/NAME.token
agentName: NAME
kind: claude_code
workspace: /srv/workspaces/NAME
model: claude-sonnet-5-5
outbox: /state/NAME.outbox.jsonl
```

5. Run `docker compose kill -s HUP runner`.
6. Check that the agent state changes to `idle` in 10 seconds.

### 18.3 Add a Lane B agent

1. Do steps 1 and 2 of section 18.2 with the lane `B`.
2. On the remote machine, install Node.js 24 and pnpm. For OpenCode agents, install the `opencode` CLI.
3. Copy the repository to `/opt/agent-hub`. Run `pnpm install --frozen-lockfile` and `pnpm --filter connector build` in that folder.
4. Create the user `agenthub`. Create the folders `/etc/agent-hub`, `/var/lib/agent-hub`, and the workspace folder. Give the user the folders `/var/lib/agent-hub` and the workspace.
5. Write the token to `/etc/agent-hub/NAME.token` with mode 600 and the owner `agenthub`.
6. Write `/etc/agent-hub/connector.yaml` as in section 10.4. Write `/etc/agent-hub/connector.env` with `ANTHROPIC_API_KEY` for Claude Code agents.
7. Write the systemd unit of section 10.4 to `/etc/systemd/system/agent-hub-connector.service`.
8. Run `systemctl daemon-reload` and `systemctl enable --now agent-hub-connector`.
9. Check that the agent state changes to `idle` in 10 seconds.

### 18.4 Add a Lane C agent

1. In the dashboard, create an agent with the kind `mcp_generic` and the lane `C`. Create a credential. Copy the token.
2. In the MCP client of the agent, set the server URL to `https://HUB_HOST/mcp` and the header `Authorization: Bearer TOKEN`. For a Claude Code agent, run `claude mcp add --transport http agent-hub https://HUB_HOST/mcp --header "Authorization: Bearer TOKEN"`.
3. Tell the agent to call `report_status` at least every 60 seconds while it works.
4. Check that the agent state changes to `idle` after its first `report_status` call.

### 18.5 Rotate a credential

1. Create a new credential for the agent.
2. Write the new token to the token file of the agent.
3. For the runner, run `docker compose kill -s HUP runner`. For a connector, run `systemctl restart agent-hub-connector`.
4. Check that the agent is online.
5. Revoke the old credential.

### 18.6 Revoke a leaked credential

1. Open the agent in the dashboard. Select Revoke on the credential. The connection closes in 5 seconds.
2. Read the audit log for the agent for the time of the leak. Look for commands and events from unknown hosts.
3. Do section 18.5, steps 1 to 4.

### 18.7 Upgrade

1. Make a backup now: `docker compose exec -T postgres pg_dump -U $POSTGRES_USER -Fc $POSTGRES_DB > before-upgrade.dump`.
2. Copy the new version of the repository to `/opt/agent-hub`. Keep `.env` and `agents.d`.
3. Run `docker compose build`.
4. Run `docker compose up -d`.
5. Check that `https://HUB_HOST/readyz` returns 200 and that each agent is online.
6. Start one test task on one agent.

To roll back, put the previous version of the repository in `/opt/agent-hub`, run `docker compose up -d --build`, and do section 18.8 with `before-upgrade.dump`.

### 18.8 Restore the database

1. Copy the dump file to the host.
2. Stop the hub: `docker compose stop hub`.
3. Restore: `docker compose exec -T postgres pg_restore -U $POSTGRES_USER -d $POSTGRES_DB --clean --if-exists < FILE.dump`.
4. Start the hub: `docker compose start hub`.
5. Check that `/readyz` returns 200. Connectors send the events that the restored database does not have.

### 18.9 An agent shows offline

1. Read the logs of the runner or the connector: `docker compose logs --tail 100 runner`.
2. If the log shows `401`, the credential is wrong or expired. Do section 18.5.
3. If the log shows connection errors, check the DNS name, the firewall, and the clock of the machine.
4. If the log shows `no_api_key`, set `ANTHROPIC_API_KEY` and restart the runner or the connector.
5. If the log shows `gap`, the connector sends events again from the number that the hub expects. Wait 30 seconds.

