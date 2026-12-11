## 6 Data design

### 6.1 Entities

The database has these tables: `operators`, `agents`, `credentials`, `sessions`, `tasks`, `events`, `approvals`, `messages`, `policies`, `voice_sessions`, and `audit_log`. Figure 3 shows the relations.

### 6.2 Schema

Run this schema as migration 0001.

```sql
CREATE TABLE operators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  totp_secret_enc bytea NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','operator','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('claude_code','opencode','mcp_generic')),
  lane text NOT NULL CHECK (lane IN ('A','B','C')),
  host_label text NOT NULL,
  workspace_path text,
  state text NOT NULL DEFAULT 'offline'
    CHECK (state IN ('offline','idle','working','waiting_approval','error')),
  last_agent_seq bigint NOT NULL DEFAULT 0,
  last_seen_at timestamptz,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('connector','mcp')),
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  external_session_id text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','closed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  session_id uuid REFERENCES sessions(id),
  prompt text NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','succeeded','failed','cancelled')),
  created_by uuid REFERENCES operators(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  summary text,
  cost_usd numeric(10,4),
  duration_ms integer
);
CREATE INDEX tasks_agent_state_idx ON tasks (agent_id, state);

CREATE TABLE events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  agent_seq bigint NOT NULL,
  session_id uuid,
  task_id uuid,
  type text NOT NULL,
  ts timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  UNIQUE (agent_id, agent_seq)
);
CREATE INDEX events_agent_seq_idx ON events (agent_id, seq);
CREATE INDEX events_received_idx ON events (received_at);

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id uuid REFERENCES tasks(id),
  tool_name text NOT NULL,
  input jsonb NOT NULL,
  reason text,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','approved','denied','expired')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by uuid REFERENCES operators(id)
);
CREATE INDEX approvals_pending_idx ON approvals (state, expires_at);

CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('operator_to_agent','agent_to_operator')),
  via text NOT NULL CHECK (via IN ('text','voice')),
  body text NOT NULL,
  operator_id uuid REFERENCES operators(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid REFERENCES agents(id) ON DELETE CASCADE,
  tool_pattern text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('allow','ask','deny')),
  priority integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE voice_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_id uuid NOT NULL REFERENCES operators(id),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  room_name text NOT NULL UNIQUE,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  actor_kind text NOT NULL CHECK (actor_kind IN ('operator','agent','system')),
  actor_id uuid,
  action text NOT NULL,
  target text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_ts_idx ON audit_log (ts);
```

### 6.3 Data rules

1. The `events.seq` column is the global order. Clients use it to resume.
2. The `events.agent_seq` column is the order from one agent. It detects gaps and duplicates.
3. The database stores only the SHA-256 hash of a credential token. The plain token is shown one time, when an admin creates it.
4. A daily job deletes events with `received_at` older than 14 days. A daily job deletes audit rows older than 365 days.
5. A policy with `agent_id` null applies to all agents. A policy for one agent wins over a global policy. A lower `priority` number wins inside the same scope. If no policy matches, the decision is `ask`.

