import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { Pool, type QueryResult } from "pg";
import { createHash, randomBytes, getRandomValues, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  verifyPassword,
  verifyTotp,
  decryptTotpSecret,
  makeSessionId,
  makeCsrfToken,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
  SessionStore,
  LockoutStore,
} from "./auth.js";
import { auditLog } from "./audit.js";
import { registerWebSocketRoutes } from "./websockets.js";
import type { DashboardBroadcaster } from "./dashboard.js";
import type { EventPipeline } from "./event-pipeline.js";
import type { PresenceTracker } from "./presence.js";
import type { CommandTracker } from "./commands.js";
import WebSocket from "ws";
import type { Command, CommandResult } from "../../shared/src/schemas.js";
import type { HubConfig } from "./config.js";
import { sendApprovalDecision } from "./approval-commands.js";
import { AlertsManager } from "./alerts.js";
import { AccessToken, VideoGrant } from "livekit-server-sdk";
import { removeRunnerConfig, runnerEnabled, setRunnerEnabled, writeRunnerConfig } from "./runner-config.js";

declare module "fastify" {
  interface FastifyRequest {
    operator?: { id: string; email: string; role: string; csrfToken: string };
    agentId?: string;
  }
}

type Role = "admin" | "operator" | "viewer";

// Spec 11.6: 60 REST requests per minute for each operator, then 429.
const REST_REQUESTS_PER_MINUTE = 60;
const REST_WINDOW_MS = 60_000;

interface RateRecord {
  count: number;
  windowStart: number;
}

const restRateByOperator = new Map<string, RateRecord>();

function checkRestRate(operatorId: string): boolean {
  const now = Date.now();
  let rec = restRateByOperator.get(operatorId);
  if (!rec || now - rec.windowStart >= REST_WINDOW_MS) {
    rec = { count: 0, windowStart: now };
  }
  rec.count += 1;
  restRateByOperator.set(operatorId, rec);
  return rec.count <= REST_REQUESTS_PER_MINUTE;
}

export interface CommandSocketRegistry {
  connectorSockets: Map<string, WebSocket>;
  onCommandResult: (agentId: string, result: CommandResult) => void;
  credentialsByAgent: Map<string, string>;
}

function problem(type: string, title: string, status: number, detail?: string) {
  const body: Record<string, unknown> = { type, title, status };
  if (detail !== undefined) body.detail = detail;
  return body;
}

function headerString(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value[0] : value;
}

function requireRole(allowed: Role[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void | unknown> => {
    const op = request.operator;
    if (!op) return reply.code(401).send(problem("unauthenticated", "Not signed in", 401));
    if (!allowed.includes(op.role as Role)) {
      return reply.code(403).send(problem("forbidden", "Insufficient role", 403));
    }
  };
}

function requireCsrf(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  return (async () => {
    const token = headerString(request.headers["x-csrf-token"]);
    const op = request.operator;
    if (!op || !token || token !== op.csrfToken) {
      reply.code(403).send(problem("csrf", "Invalid or missing CSRF token", 403));
      return;
    }
  })();
}

  // Spec 8.1: commandId is a UUID v7 created by the hub.
  function uuidv7(): string {
    const bytes = getRandomValues(new Uint8Array(16));
    const ms = Date.now();
    // 48-bit timestamp (big-endian) in the first 6 bytes.
    bytes[0]! = (ms >> 40) & 0xff;
    bytes[1]! = (ms >> 32) & 0xff;
    bytes[2]! = (ms >> 24) & 0xff;
    bytes[3]! = (ms >> 16) & 0xff;
    bytes[4]! = (ms >> 8) & 0xff;
    bytes[5]! = ms & 0xff;
    // Version 7 in the high nibble of byte 6; RFC variant (10xx) in byte 8.
    bytes[6]! = (bytes[6]! & 0x0f) | 0x70;
    bytes[8]! = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => (b ?? 0).toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function commandFor(agentId: string, operatorId: string, type: Command["type"], payload: Record<string, unknown>): Command {
    return {
      schemaVersion: 1,
      commandId: uuidv7(),
      agentId,
      type,
      issuedAt: new Date().toISOString(),
      issuedBy: operatorId,
      payload,
    };
  }


export function registerRoutes(
  server: FastifyInstance,
  pool: Pool,
  sessionStore: SessionStore,
  lockoutStore: LockoutStore,
  eventPipeline: EventPipeline,
  dashboard: DashboardBroadcaster,
  presence: PresenceTracker,
  commandTracker: CommandTracker,
  sockets: CommandSocketRegistry,
  config: HubConfig,
): void {
  const localMode = config.AUTH_MODE === "local";
  // __Host- cookies require Secure. Local mode runs over http://localhost.
  const sessionCookie = localMode ? "ah_session" : SESSION_COOKIE;
  const cookieSecure = !localMode;

  // ------------------------------------------------------------------ auth
  // Public: lets the login page hide the TOTP field in local mode.
  server.get("/auth/mode", async (_request, reply) => {
    reply.send(localMode
      ? { authMode: "local", localEmail: config.LOCAL_ADMIN_EMAIL }
      : { authMode: "totp" });
  });

  // ------------------------------------------------------- session middleware
  server.addHook("preHandler", async (request, reply) => {
    const cookieValue = (request as unknown as { cookies?: Record<string, string> }).cookies?.[sessionCookie];
    if (!cookieValue) return;
    const signed = (request as unknown as { unsignCookie: (value: string) => { valid: boolean; value?: string } | false }).unsignCookie(cookieValue);
    if (!signed || !signed.valid || typeof signed.value !== "string") return;
    const record = sessionStore.get(signed.value);
    if (!record || sessionStore.isExpired(record)) {
      sessionStore.delete(signed.value);
      return;
    }
    const result = await pool.query(
      "SELECT id, email, role FROM operators WHERE id = $1 AND disabled_at IS NULL",
      [record.operatorId],
    );
    const operator = result.rows[0];
    if (!operator) {
      sessionStore.delete(signed.value);
      return;
    }
    sessionStore.touch(signed.value);
    // Renew the idle cookie on each valid request so active operators stay
    // signed in (absolute 12 h limit still enforced server-side).
    reply.setCookie(sessionCookie, signed.value, {
      path: "/",
      httpOnly: true,
      secure: cookieSecure,
      sameSite: "strict",
      signed: true,
      maxAge: Math.floor(SESSION_IDLE_MS / 1000),
    });
    request.operator = {
      id: operator.id,
      email: operator.email,
      role: operator.role,
      csrfToken: record.csrfToken,
    };
    if (!checkRestRate(operator.id)) {
      reply.code(429).send(problem("rate_limited", "Too many requests. Try again later.", 429));
      return;
    }
  });

  server.post<{ Body: { email?: unknown; password?: unknown; code?: unknown } }>(
    "/auth/login",
    async (request, reply) => {
      const { email, password, code } = request.body;
      if (typeof email !== "string" || typeof password !== "string" || (!localMode && typeof code !== "string")) {
        reply.code(400).send(problem("invalid_request", localMode ? "email and password are required" : "email, password and code are required", 400));
        return;
      }
      const invalidMessage = localMode ? "Invalid email or password" : "Invalid email, password or code";

      const clientIp = request.ip;
      if (lockoutStore.isLocked(email) || lockoutStore.isLocked(clientIp)) {
        reply.code(429).send(problem("locked", "Too many failed logins. Try again later.", 429));
        return;
      }

      const result = await pool.query(
        "SELECT id, email, password_hash, totp_secret_enc, role, disabled_at FROM operators WHERE email = $1",
        [email],
      );
      const operator = result.rows[0];
      if (!operator) {
        lockoutStore.recordFailure(email);
        lockoutStore.recordFailure(clientIp);
        await auditLog(pool, "system", "login_failed", email, { reason: "unknown_operator" });
        reply.code(401).send(problem("invalid_credentials", invalidMessage, 401));
        return;
      }
      if (operator.disabled_at) {
        await auditLog(pool, "operator", "login_failed", email, {
          reason: "disabled",
          operator_id: operator.id,
        }, operator.id);
        reply.code(403).send(problem("disabled", "Operator is disabled", 403));
        return;
      }

      let passwordOk = false;
      try {
        passwordOk = await verifyPassword(operator.password_hash, password);
      } catch {
        passwordOk = false;
      }
      if (!passwordOk) {
        lockoutStore.recordFailure(email);
        lockoutStore.recordFailure(clientIp);
        await auditLog(pool, "operator", "login_failed", email, {
          reason: "wrong_password",
          operator_id: operator.id,
        }, operator.id);
        reply.code(401).send(problem("invalid_credentials", invalidMessage, 401));
        return;
      }

      if (!localMode) {
        let totpOk = false;
        try {
          const secret = await decryptTotpSecret(operator.totp_secret_enc);
          totpOk = verifyTotp(typeof code === "string" ? code : "", secret);
        } catch {
          totpOk = false;
        }
        if (!totpOk) {
          lockoutStore.recordFailure(email);
          lockoutStore.recordFailure(clientIp);
          await auditLog(pool, "operator", "login_failed", email, {
            reason: "wrong_totp",
            operator_id: operator.id,
          }, operator.id);
          reply.code(401).send(problem("invalid_credentials", invalidMessage, 401));
          return;
        }
      }

      lockoutStore.clear(email);
      lockoutStore.clear(clientIp);
      await auditLog(pool, "operator", "login", operator.email, {}, operator.id);

      const sessionId = makeSessionId();
      const csrfToken = makeCsrfToken();
      const sessionHash = sessionStore.create(sessionId, operator.id, csrfToken);

      reply.setCookie(sessionCookie, sessionHash, {
        path: "/",
        httpOnly: true,
        secure: cookieSecure,
        sameSite: "strict",
        signed: true,
        maxAge: Math.floor(SESSION_IDLE_MS / 1000),
      });

      reply.send({
        operator: { id: operator.id, email: operator.email, role: operator.role },
        csrfToken,
      });
    },
  );

  server.post("/auth/logout", async (request, reply) => {
    const cookieValue = (request as unknown as { cookies?: Record<string, string> }).cookies?.[sessionCookie];
    if (cookieValue) {
      const signed = (request as unknown as { unsignCookie: (value: string) => { valid: boolean; value?: string } | false }).unsignCookie(cookieValue);
      if (signed && signed.valid && typeof signed.value === "string") {
        sessionStore.delete(signed.value);
      }
    }
    reply.clearCookie(sessionCookie, { path: "/" });
    reply.send({ ok: true });
  });

  server.get("/me", async (request, reply) => {
    const op = request.operator;
    if (!op) {
      reply.code(401).send(problem("unauthenticated", "Not signed in", 401));
      return;
    }
    reply.send({ operator: { id: op.id, email: op.email, role: op.role }, csrfToken: op.csrfToken });
  });

  // -------------------------------------------------------- agents (viewer+)
  server.get(
    "/agents",
    { preHandler: [requireRole(["admin", "operator", "viewer"])] },
    async (_request, reply) => {
      const result = await pool.query(
        `SELECT agent.id, agent.name, agent.kind, agent.lane, agent.host_label,
                agent.state, agent.last_seen_at, agent.disabled_at,
                task.id AS current_task_id, task.prompt AS current_task_title,
                task.state AS current_task_state, task.cost_usd::float8 AS current_task_cost_usd
         FROM agents AS agent
         LEFT JOIN LATERAL (
           SELECT id, prompt, state, cost_usd
           FROM tasks
           WHERE agent_id = agent.id AND state IN ('queued', 'running')
           ORDER BY created_at DESC
           LIMIT 1
         ) AS task ON true
         ORDER BY agent.name`,
      );
      reply.send({ agents: result.rows });
    },
  );

  server.post<{ Body: { name?: unknown; kind?: unknown; lane?: unknown; host_label?: unknown; workspace_path?: unknown } }>(
    "/agents",
    { preHandler: [requireRole(["admin"]), requireCsrf] },
    async (request, reply) => {
      const { name, kind, lane, host_label, workspace_path } = request.body;
      const schema = z.object({
        name: z.string().min(1),
        kind: z.enum(["claude_code", "opencode", "mcp_generic"]),
        lane: z.enum(["A", "B", "C"]),
        host_label: z.string().min(1),
        workspace_path: z.string().optional(),
      });
      let parsed: z.infer<typeof schema>;
      try {
        parsed = schema.parse({ name, kind, lane, host_label, workspace_path });
      } catch {
        reply.code(400).send(problem("invalid_request", "Invalid agent fields", 400));
        return;
      }
      try {
        const result = await pool.query(
          `INSERT INTO agents (name, kind, lane, host_label, workspace_path)
           VALUES ($1,$2,$3,$4,$5) RETURNING id, name, kind, state`,
          [parsed.name, parsed.kind, parsed.lane, parsed.host_label, parsed.workspace_path ?? null],
        );
        const agent = result.rows[0] as { id: string; name: string; kind: string; state: string };
        if (runnerEnabled(config) && (parsed.kind === "opencode" || parsed.kind === "claude_code")) {
          const token = "ahc_" + randomBytes(32).toString("base64url");
          const tokenHash = createHash("sha256").update(token).digest("hex");
          const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
          const credential = await pool.query(
            `INSERT INTO credentials (id, agent_id, kind, token_hash, expires_at)
             VALUES (gen_random_uuid(), $1, 'connector', $2, $3) RETURNING id`,
            [agent.id, tokenHash, expiresAt],
          );
          await writeRunnerConfig(config, {
            id: agent.id,
            name: agent.name,
            kind: agent.kind,
            workspacePath: parsed.workspace_path ?? null,
          }, token);
          await auditLog(pool, "operator", "credential_create", credential.rows[0].id, {
            agent_id: agent.id,
            kind: "connector",
            runner: true,
          }, request.operator!.id);
        }
        await auditLog(pool, "operator", "agent_create", agent.id, {
          name: parsed.name,
          kind: parsed.kind,
        }, request.operator!.id);
        reply.send(agent);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("unique")) {
          reply.code(409).send(problem("agent_exists", "Agent name already exists", 409));
          return;
        }
        throw err;
      }
    },
  );

  server.patch<{ Params: { id: string }; Body: { name?: unknown; disabled?: unknown } }>(
    "/agents/:id",
    { preHandler: [requireRole(["admin"]), requireCsrf] },
    async (request, reply) => {
      const { id } = request.params;
      const { name, disabled } = request.body;
      const patchSchema = z.object({
        name: z.string().min(1).optional(),
        disabled: z.boolean().optional(),
      });
      let parsed: z.infer<typeof patchSchema>;
      try {
        parsed = patchSchema.parse({ name, disabled });
      } catch {
        reply.code(400).send(problem("invalid_request", "name must be non-empty and disabled must be boolean", 400));
        return;
      }
      const sets: string[] = [];
      const values: unknown[] = [];
      if (parsed.name !== undefined) {
        sets.push(`name = $${values.push(parsed.name)}`);
      }
      if (parsed.disabled !== undefined) {
        sets.push(`disabled_at = $${values.push(parsed.disabled ? new Date() : null)}`);
      }
      if (sets.length === 0) {
        reply.code(400).send(problem("invalid_request", "Nothing to update", 400));
        return;
      }
      values.push(id);
      let result: QueryResult<{ id: string; name: string; disabled_at: string | null }>;
      try {
        result = await pool.query(
          `UPDATE agents SET ${sets.join(", ")} WHERE id = $${values.length} RETURNING id, name, disabled_at`,
          values,
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("unique") || message.includes("duplicate key")) {
          reply.code(409).send(problem("agent_exists", "Agent name already exists", 409));
          return;
        }
        throw err;
      }
      if (result.rowCount === 0) {
        reply.code(404).send(problem("not_found", "Agent not found", 404));
        return;
      }
      if (parsed.disabled !== undefined) {
        await setRunnerEnabled(config, id, !parsed.disabled);
      }
      await auditLog(pool, "operator", "agent_update", id, {
        name,
        disabled,
      }, request.operator!.id);
      reply.send(result.rows[0]);
    },
  );

  server.delete<{ Params: { id: string } }>(
    "/agents/:id",
    { preHandler: [requireRole(["admin"]), requireCsrf] },
    async (request, reply) => {
      const { id } = request.params;
      const result = await pool.query("DELETE FROM agents WHERE id = $1 RETURNING id", [id]);
      if (result.rowCount === 0) {
        reply.code(404).send(problem("not_found", "Agent not found", 404));
        return;
      }
      await removeRunnerConfig(config, id);
      await auditLog(pool, "operator", "agent_delete", id, {}, request.operator!.id);
      reply.send({ ok: true });
    },
  );

  // ---------------------------------------------------- credentials (admin)
  server.get<{ Params: { agentId: string } }>(
    "/agents/:agentId/credentials",
    { preHandler: [requireRole(["admin"])] },
    async (request, reply) => {
      const result = await pool.query(
        `SELECT id, kind, created_at, expires_at, revoked_at, last_used_at
         FROM credentials WHERE agent_id = $1 ORDER BY created_at DESC`,
        [request.params.agentId],
      );
      reply.send({ credentials: result.rows });
    },
  );

  server.post<{ Params: { agentId: string }; Body: { kind?: unknown } }>(
    "/agents/:agentId/credentials",
    { preHandler: [requireRole(["admin"]), requireCsrf] },
    async (request, reply) => {
      const { agentId } = request.params;
      const { kind } = request.body;
      const schema = z.object({ kind: z.enum(["connector", "mcp"]) });
      let parsed: z.infer<typeof schema>;
      try {
        parsed = schema.parse({ kind });
      } catch {
        reply.code(400).send(problem("invalid_request", "kind must be 'connector' or 'mcp'", 400));
        return;
      }
      const prefix = parsed.kind === "connector" ? "ahc_" : "ahm_";
      const token = prefix + randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const agent = await pool.query("SELECT id FROM agents WHERE id = $1", [agentId]);
      if (agent.rowCount === 0) {
        reply.code(404).send(problem("not_found", "Agent not found", 404));
        return;
      }
      const expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
      const result = await pool.query(
        `INSERT INTO credentials (id, agent_id, kind, token_hash, expires_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4)
         RETURNING id`,
        [agentId, parsed.kind, tokenHash, expiresAt],
      );
      await auditLog(pool, "operator", "credential_create", result.rows[0].id, {
        agent_id: agentId,
        kind: parsed.kind,
      }, request.operator!.id);
      reply.send({ id: result.rows[0].id, token }); // token shown once
    },
  );

  server.delete<{ Params: { id: string } }>(
    "/credentials/:id",
    { preHandler: [requireRole(["admin"]), requireCsrf] },
    async (request, reply) => {
      const { id } = request.params;
      const result = await pool.query(
        "UPDATE credentials SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id",
        [id],
      );
      if (result.rowCount === 0) {
        reply.code(404).send(problem("not_found", "Credential not found or already revoked", 404));
        return;
      }
      await auditLog(pool, "operator", "credential_revoke", id, {}, request.operator!.id);
      reply.send({ ok: true });
    },
  );

  server.get(
    "/policies",
    { preHandler: [requireRole(["admin"])] },
    async (_request, reply) => {
      const result = await pool.query(
        `SELECT id, agent_id, tool_pattern, decision, priority, created_at
         FROM policies ORDER BY priority, tool_pattern, agent_id NULLS FIRST`,
      );
      reply.send({ policies: result.rows });
    },
  );

  server.put<{ Body: { policies?: unknown } }>(
    "/policies",
    { preHandler: [requireRole(["admin"]), requireCsrf] },
    async (request, reply) => {
      const schema = z.object({
        policies: z.array(z.object({
          agent_id: z.string().uuid().nullable().optional(),
          tool_pattern: z.string().min(1).max(255),
          decision: z.enum(["allow", "ask", "deny"]),
          priority: z.number().int().min(0).max(10_000),
        })).max(1_000),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        reply.code(400).send(problem("invalid_request", "Invalid policy list", 400));
        return;
      }

      const client = await pool.connect();
      let transactionOpen = false;
      let policyLock = false;
      try {
        await client.query("SELECT pg_advisory_lock($1)", [1095193936]);
        policyLock = true;
        await client.query("BEGIN");
        transactionOpen = true;
        await client.query("DELETE FROM policies");
        for (const policy of parsed.data.policies) {
          await client.query(
            `INSERT INTO policies (agent_id, tool_pattern, decision, priority)
             VALUES ($1, $2, $3, $4)`,
            [policy.agent_id ?? null, policy.tool_pattern, policy.decision, policy.priority],
          );
        }
        await client.query("COMMIT");
        transactionOpen = false;
        await client.query(
          `INSERT INTO audit_log (actor_kind, actor_id, action, target, detail)
           VALUES ('operator', $1, 'policies_replace', NULL, $2)`,
          [request.operator!.id, JSON.stringify({ count: parsed.data.policies.length })],
        );
        const livePolicies = await client.query(
          `SELECT agent_id AS "agentId", tool_pattern AS "toolPattern", decision, priority FROM policies ORDER BY priority`,
        );
        for (const [agentId, socket] of sockets.connectorSockets) {
          const applicable = livePolicies.rows.filter((policy) => policy.agentId === null || policy.agentId === agentId);
          if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ t: "policies", policies: applicable }));
        }
      } catch (error) {
        if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        if (policyLock) await client.query("SELECT pg_advisory_unlock($1)", [1095193936]).catch(() => undefined);
        client.release();
      }
      reply.send({ ok: true });
    },
  );

  server.get<{ Querystring: { state?: string } }>(
    "/approvals",
    { preHandler: [requireRole(["admin", "operator", "viewer"])] },
    async (request, reply) => {
      const parsed = z.object({ state: z.enum(["pending", "approved", "denied", "expired", "resolved"]).default("pending") }).safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send(problem("invalid_request", "Invalid approval state", 400));
        return;
      }
      const resolved = parsed.data.state === "resolved";
      const result = await pool.query(
        `SELECT approval.id, approval.agent_id, agent.name AS agent_name, approval.task_id,
                approval.tool_name, approval.input, approval.reason, approval.state,
                approval.requested_at, approval.expires_at, approval.decided_at,
                approval.decided_by, decider.email AS decided_by_email
         FROM approvals AS approval JOIN agents AS agent ON agent.id = approval.agent_id
         LEFT JOIN operators AS decider ON decider.id = approval.decided_by
         WHERE ${resolved ? "approval.state <> 'pending'" : "approval.state = $1"}
         ORDER BY COALESCE(approval.decided_at, approval.requested_at) DESC
         ${resolved ? "LIMIT 20" : ""}`,
        resolved ? [] : [parsed.data.state],
      );
      reply.send({ approvals: result.rows });
    },
  );

  server.post<{ Params: { id: string }; Body: { decision?: unknown } }>(
    "/approvals/:id/decision",
    { preHandler: [requireRole(["admin", "operator"]), requireCsrf] },
    async (request, reply) => {
      const parsed = z.object({ decision: z.enum(["approved", "denied"]) }).safeParse(request.body);
      const approvalId = z.string().uuid().safeParse(request.params.id);
      if (!parsed.success || !approvalId.success) {
        reply.code(400).send(problem("invalid_request", "A valid decision and approval id are required", 400));
        return;
      }
      const updated = await pool.query<{ id: string; agent_id: string; task_id: string | null }>(
        `UPDATE approvals SET state = $2, decided_at = now(), decided_by = $3
         WHERE id = $1 AND state = 'pending' AND expires_at > now()
         RETURNING id, agent_id, task_id`,
        [approvalId.data, parsed.data.decision, request.operator!.id],
      );
      const approval = updated.rows[0];
      if (!approval) {
        reply.code(409).send(problem("approval_decided", "Approval is no longer pending", 409));
        return;
      }
      await auditLog(pool, "operator", "approval_decide", approval.id, {
        decision: parsed.data.decision,
        agent_id: approval.agent_id,
      }, request.operator!.id);
      await eventPipeline.recordApprovalDecided(approval.agent_id, approval.task_id, {
        approvalId: approval.id,
        decision: parsed.data.decision,
        decidedBy: request.operator!.id,
      });
      const socket = sockets.connectorSockets.get(approval.agent_id);
      if (socket) await sendApprovalDecision(pool, socket, approval.agent_id, approval.id, parsed.data.decision, request.operator!.id);
      reply.send({ id: approval.id, state: parsed.data.decision });
    },
  );

  server.get<{
    Querystring: { actor?: string; action?: string; from?: string; to?: string; limit?: string; offset?: string };
  }>(
    "/audit",
    { preHandler: [requireRole(["admin"])] },
    async (request, reply) => {
      const querySchema = z.object({
        actor: z.enum(["operator", "agent", "system"]).optional(),
        action: z.string().max(128).optional(),
        from: z.string().datetime().optional(),
        to: z.string().datetime().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
      });
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        reply.code(400).send(problem("invalid_request", "Invalid audit filters", 400));
        return;
      }
      const filters: string[] = [];
      const values: unknown[] = [];
      if (parsed.data.actor) filters.push(`actor_kind = $${values.push(parsed.data.actor)}`);
      if (parsed.data.action) filters.push(`action = $${values.push(parsed.data.action)}`);
      if (parsed.data.from) filters.push(`ts >= $${values.push(parsed.data.from)}`);
      if (parsed.data.to) filters.push(`ts <= $${values.push(parsed.data.to)}`);
      const where = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";
      const count = await pool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM audit_log ${where}`,
        values,
      );
      const rows = await pool.query(
        `SELECT id, ts, actor_kind, actor_id, action, target, detail
         FROM audit_log ${where} ORDER BY ts DESC, id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, parsed.data.limit, parsed.data.offset],
      );
      reply.send({
        entries: rows.rows,
        total: Number(count.rows[0]?.total ?? 0),
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      });
    },
  );

  // ---------------------------------------------------------------- commands
  async function requireAgent(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ id: string; state: string; lane: string } | null> {
    const { id } = request.params as { id: string };
    const result = await pool.query<{ id: string; state: string; lane: string; disabled_at: Date | null }>(
      "SELECT id, state, lane, disabled_at FROM agents WHERE id = $1",
      [id],
    );
    const agent = result.rows[0];
    if (!agent) {
      reply.code(404).send(problem("not_found", "Agent not found", 404));
      return null;
    }
    if (agent.disabled_at !== null) {
      reply.code(409).send(problem("agent_disabled", "Agent is disabled", 409));
      return null;
    }
    if (agent.state === "offline") {
      reply.code(409).send(problem("agent_offline", "Agent is offline", 409));
      return null;
    }
    return agent;
  }

  async function hasRunningTask(agentId: string): Promise<boolean> {
    const result = await pool.query<{ id: string }>(
      "SELECT id FROM tasks WHERE agent_id = $1 AND state = 'running' LIMIT 1",
      [agentId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  server.post<{ Params: { id: string }; Body: { prompt?: unknown } }>(
    "/agents/:id/tasks",
    { preHandler: [requireRole(["operator", "admin"]), requireCsrf] },
    async (request, reply) => {
      const agent = await requireAgent(request, reply);
      if (!agent) return;
      const { id: agentId } = agent;
      const { prompt } = request.body;
      if (typeof prompt !== "string" || prompt.length === 0) {
        reply.code(400).send(problem("invalid_request", "prompt is required", 400));
        return;
      }
      if (await hasRunningTask(agentId)) {
        reply.code(409).send(problem("agent_busy", "Agent already has a running task", 409));
        return;
      }
      const operatorId = request.operator!.id;
      const taskResult = await pool.query<{ id: string }>(
        `INSERT INTO tasks (agent_id, prompt, created_by)
         VALUES ($1, $2, $3) RETURNING id`,
        [agentId, prompt, operatorId],
      );
      const taskId = taskResult.rows[0]!.id;
      if (agent.lane === "C") {
        await auditLog(pool, "operator", "task_queue", taskId, {
          agent_id: agentId,
          operator_id: operatorId,
        }, operatorId);
        reply.code(202).send({ id: taskId, state: "queued" });
        return;
      }
      const command = commandFor(agentId, operatorId, "start_task", { taskId, prompt });
      try {
        await commandTracker.send(agentId, command, taskId);
        await auditLog(pool, "operator", "command", taskId, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
        });
        reply.code(202).send({ id: taskId, state: "queued" });
      } catch (error) {
        await pool.query("UPDATE tasks SET state = 'failed', finished_at = now(), summary = $2 WHERE id = $1", [
          taskId,
          error instanceof Error ? error.message : String(error),
        ]);
        await auditLog(pool, "operator", "command", taskId, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
          error: error instanceof Error ? error.message : String(error),
        });
        reply.code(504).send(problem("command_timeout", "Command result not received in time", 504));
      }
    },
  );

  server.post<{ Params: { id: string }; Body: { text?: unknown; via?: unknown } }>(
    "/agents/:id/messages",
    { preHandler: [requireRole(["operator", "admin"]), requireCsrf] },
    async (request, reply) => {
      const agent = await requireAgent(request, reply);
      if (!agent) return;
      const { id: agentId } = agent;
      if (agent.lane !== "C" && !(await hasRunningTask(agentId))) {
        reply.code(409).send(problem("agent_busy", "Agent has no running task to message", 409));
        return;
      }
      const { text, via } = request.body;
      if (typeof text !== "string" || text.length === 0) {
        reply.code(400).send(problem("invalid_request", "text is required", 400));
        return;
      }
      if (typeof via !== "string" || !["text", "voice"].includes(via)) {
        reply.code(400).send(problem("invalid_request", "via must be 'text' or 'voice'", 400));
        return;
      }
      const operatorId = request.operator!.id;
      await pool.query(
        `INSERT INTO messages (agent_id, direction, via, body, operator_id)
         VALUES ($1, 'operator_to_agent', $2, $3, $4)`,
        [agentId, via, text, operatorId],
      );
      if (agent.lane === "C") {
        await auditLog(pool, "operator", "message_queue", agentId, {
          agent_id: agentId,
          operator_id: operatorId,
        }, operatorId);
        reply.code(202).send({ ok: true });
        return;
      }
      const command = commandFor(agentId, operatorId, "send_message", { text, via });
      try {
        await commandTracker.send(agentId, command);
        await auditLog(pool, "operator", "command", agentId, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
        });
        reply.code(202).send({ ok: true });
      } catch (error) {
        await auditLog(pool, "operator", "command", agentId, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
          error: error instanceof Error ? error.message : String(error),
        });
        reply.code(504).send(problem("command_timeout", "Command result not received in time", 504));
      }
    },
  );

  server.post<{ Params: { id: string } }>(
    "/agents/:id/interrupt",
    { preHandler: [requireRole(["operator", "admin"]), requireCsrf] },
    async (request, reply) => {
      const agent = await requireAgent(request, reply);
      if (!agent) return;
      const { id: agentId } = agent;
      const taskResult = await pool.query<{ id: string; state: string }>(
        "SELECT id, state FROM tasks WHERE agent_id = $1 AND state IN ('queued','running') ORDER BY created_at DESC LIMIT 1",
        [agentId],
      );
      const task = taskResult.rows[0];
      if (!task) {
        reply.code(409).send(problem("no_task", "Agent has no task to interrupt", 409));
        return;
      }
      const operatorId = request.operator!.id;
      const command = commandFor(agentId, operatorId, "interrupt", { taskId: task.id });
      try {
        await commandTracker.send(agentId, command, task.id);
        if (task.state === "queued") {
          await pool.query(
            "UPDATE tasks SET state = 'cancelled', finished_at = now() WHERE id = $1 AND state = 'queued'",
            [task.id],
          );
        }
        await auditLog(pool, "operator", "command", task.id, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
        });
        reply.code(202).send({ id: task.id, state: task.state === "queued" ? "cancelled" : "interrupting" });
      } catch (error) {
        await auditLog(pool, "operator", "command", task.id, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
          error: error instanceof Error ? error.message : String(error),
        });
        reply.code(504).send(problem("command_timeout", "Command result not received in time", 504));
      }
    },
  );

  // ---------------------------------------------------------------- voice
  // Spec 13 step 2: POST /v1/voice/token mints a LiveKit access token for a voice call.
  server.post<{ Body: { agentId?: unknown } }>(
    "/voice/token",
    { preHandler: [requireRole(["operator", "admin"]), requireCsrf] },
    async (request, reply) => {
      const { agentId } = request.body;
      const parsed = z.string().uuid().safeParse(agentId);
      if (!parsed.success) {
        reply.code(400).send(problem("invalid_request", "A valid agent id is required", 400));
        return;
      }
      const operatorId = request.operator!.id;
      const agent = await pool.query<{ id: string; name: string; state: string; disabled_at: Date | null }>(
        "SELECT id, name, state, disabled_at FROM agents WHERE id = $1",
        [parsed.data],
      );
      const row = agent.rows[0];
      if (!row) {
        reply.code(404).send(problem("not_found", "Agent not found", 404));
        return;
      }
      if (row.disabled_at !== null) {
        reply.code(409).send(problem("agent_disabled", "Agent is disabled", 409));
        return;
      }
      if (row.state === "offline") {
        reply.code(409).send(problem("agent_offline", "Agent is offline", 409));
        return;
      }
      // Spec 13.3 rule 3: one active call per operator and per agent.
      const active = await pool.query<{ id: string }>(
        `SELECT id FROM voice_sessions
         WHERE (operator_id = $1 OR agent_id = $2) AND ended_at IS NULL
         LIMIT 1`,
        [operatorId, parsed.data],
      );
      if ((active.rowCount ?? 0) > 0) {
        reply.code(409).send(problem("call_exists", "A voice call is already active for this operator or agent", 409));
        return;
      }
      const roomName = `voice-${randomUUID()}`;
      const insert = await pool.query<{ id: string }>(
        "INSERT INTO voice_sessions (operator_id, agent_id, room_name) VALUES ($1, $2, $3) RETURNING id",
        [operatorId, parsed.data, roomName],
      );
      const sessionId = insert.rows[0]!.id;
      // Spec 13 step 2: 10-minute LiveKit token, join + publish audio + subscribe.
      const accessToken = new AccessToken(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET, {
        identity: operatorId,
        ttl: 600,
      });
      accessToken.addGrant({
        room: roomName,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      } as VideoGrant);
      const token = await accessToken.toJwt();
      // Spec 13 step 3: tell the gateway to join the room.
      if (config.VOICE_GATEWAY_URL) {
        try {
          const response = await fetch(`${config.VOICE_GATEWAY_URL}/rooms`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ room: roomName, agentId: parsed.data, operatorId, agentName: row.name }),
          });
          if (!response.ok) throw new Error(`voice gateway returned ${response.status}`);
        } catch (error) {
          await pool.query("UPDATE voice_sessions SET ended_at = now() WHERE id = $1", [sessionId]);
          request.log.error({ err: error }, "Voice gateway unreachable");
          reply.code(502).send(problem("voice_gateway_unavailable", "Voice gateway is not reachable", 502));
          return;
        }
      }
      await auditLog(pool, "operator", "voice_call_create", sessionId, {
        agent_id: parsed.data,
        room: roomName,
      });
      reply.send({ token, roomName });
    },
  );

  server.delete<{ Params: { id: string } }>(
    "/voice/sessions/:id",
    { preHandler: [requireRole(["operator", "admin"]), requireCsrf] },
    async (request, reply) => {
      const { id } = request.params;
      if (!z.string().uuid().safeParse(id).success) {
        reply.code(400).send(problem("invalid_request", "A valid session id is required", 400));
        return;
      }
      const isAdmin = request.operator!.role === "admin";
      const result = await pool.query<{ operator_id: string; ended_at: Date | null }>(
        `UPDATE voice_sessions SET ended_at = now()
         WHERE id = $1 AND ended_at IS NULL AND ($2 OR operator_id = $3)
         RETURNING operator_id`,
        [id, isAdmin, request.operator!.id],
      );
      if (result.rowCount === 0) {
        reply.code(404).send(problem("not_found", "Voice session not found or already ended", 404));
        return;
      }
      await auditLog(pool, "operator", "voice_call_end", id, {}, request.operator!.id);
      reply.send({ ok: true });
    },
  );

  registerWebSocketRoutes(
    server,
    pool,
    eventPipeline,
    dashboard,
    presence,
    requireRole(["admin", "operator", "viewer"]),
    sockets.connectorSockets,
    sockets.credentialsByAgent,
    sockets.onCommandResult,
  );
}

// ---------------------------------------------------------------------------
// Bearer credential verification (12.2 step 4): ahc_/ahm_ prefix, SHA-256 hash
// ---------------------------------------------------------------------------

export async function verifyCredential(
  pool: Pool,
  token: string,
): Promise<{ agentId: string; kind: string } | null> {
  const prefix = token.slice(0, 4);
  if (prefix !== "ahc_" && prefix !== "ahm_") return null;
  const kind = prefix === "ahc_" ? "connector" : "mcp";
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const result = await pool.query(
    `SELECT id, agent_id, kind, revoked_at, expires_at FROM credentials
     WHERE token_hash = $1 AND kind = $2`,
    [tokenHash, kind],
  );
  const row = result.rows[0];
  if (!row) return null;
  if (row.revoked_at !== null) return null;
  if (new Date(row.expires_at) <= new Date()) return null;
  return { agentId: row.agent_id, kind: row.kind };
}

// ------------------------------------------------------- internal voice
// Spec 13.1: internal interfaces (bearer INTERNAL_TOKEN), never routed by Caddy.
function requireInternalToken(internalToken: string): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const authorization = headerString(request.headers.authorization);
    if (authorization !== `Bearer ${internalToken}`) {
      reply.code(401).send(problem("unauthenticated", "Invalid internal token", 401));
      return;
    }
  };
}

export function registerVoiceInternalRoutes(
  server: FastifyInstance,
  pool: Pool,
  eventPipeline: EventPipeline,
  commandTracker: CommandTracker,
  internalToken: string,
): void {
  // Spec 13 step 7 / 13.1: gateway sends transcribed text to the hub.
  server.post<{ Body: { agentId?: unknown; operatorId?: unknown; text?: unknown } }>(
    "/internal/voice/messages",
    { preHandler: [requireInternalToken(internalToken)] },
    async (request, reply) => {
      const schema = z.object({
        agentId: z.string().uuid(),
        operatorId: z.string().uuid(),
        text: z.string().min(1),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        reply.code(400).send(problem("invalid_request", "agentId, operatorId and text are required", 400));
        return;
      }
      const { agentId, operatorId, text } = parsed.data;
      const agent = await pool.query<{ id: string; state: string; lane: string }>(
        "SELECT id, state, lane FROM agents WHERE id = $1",
        [agentId],
      );
      const row = agent.rows[0];
      if (!row) {
        reply.code(404).send(problem("not_found", "Agent not found", 404));
        return;
      }
      if (row.state === "offline") {
        reply.code(409).send(problem("agent_offline", "Agent is offline", 409));
        return;
      }
      await pool.query(
        "INSERT INTO messages (agent_id, direction, via, body, operator_id) VALUES ($1, $2, $3, $4, $5)",
        [agentId, "operator_to_agent", "voice", text, operatorId],
      );
      if (row.state === "idle") {
        const taskResult = await pool.query<{ id: string }>(
          "INSERT INTO tasks (agent_id, prompt, created_by) VALUES ($1, $2, $3) RETURNING id",
          [agentId, text, operatorId],
        );
        const taskId = taskResult.rows[0]!.id;
        if (row.lane === "C") {
          await auditLog(pool, "operator", "task_queue", taskId, { agent_id: agentId, operator_id: operatorId }, operatorId);
          reply.code(202).send({ id: taskId, state: "queued" });
          return;
        }
        const command = commandFor(agentId, operatorId, "start_task", { taskId, prompt: text });
        try {
          await commandTracker.send(agentId, command, taskId);
          await auditLog(pool, "operator", "command", taskId, {
            command_id: command.commandId,
            type: command.type,
            agent_id: agentId,
            operator_id: operatorId,
          });
          reply.code(202).send({ id: taskId, state: "queued" });
        } catch (error) {
          await pool.query("UPDATE tasks SET state = $2, finished_at = now(), summary = $3 WHERE id = $1", [
            taskId,
            "failed",
            error instanceof Error ? error.message : String(error),
          ]);
          await auditLog(pool, "operator", "command", taskId, {
            command_id: command.commandId,
            type: command.type,
            agent_id: agentId,
            operator_id: operatorId,
            error: error instanceof Error ? error.message : String(error),
          });
          reply.code(504).send(problem("command_timeout", "Command result not received in time", 504));
        }
        return;
      }
      if (row.state !== "working") {
        reply.code(409).send(problem("agent_not_ready", "Agent is not ready for a voice message", 409));
        return;
      }
      const command = commandFor(agentId, operatorId, "send_message", { text, via: "voice" });
      try {
        await commandTracker.send(agentId, command);
        await auditLog(pool, "operator", "command", agentId, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
        });
        reply.code(202).send({ ok: true });
      } catch (error) {
        await auditLog(pool, "operator", "command", agentId, {
          command_id: command.commandId,
          type: command.type,
          agent_id: agentId,
          operator_id: operatorId,
          error: error instanceof Error ? error.message : String(error),
        });
        reply.code(504).send(problem("command_timeout", "Command result not received in time", 504));
      }
    },
  );

  // Spec 13.2 step 11: the gateway tells the hub when the call has ended.
  server.post<{ Body: { room?: unknown } }>(
    "/internal/voice/sessions/end",
    { preHandler: [requireInternalToken(internalToken)] },
    async (request, reply) => {
      const parsed = z.object({ room: z.string().min(1) }).safeParse(request.body);
      if (!parsed.success) {
        reply.code(400).send(problem("invalid_request", "room is required", 400));
        return;
      }
      await pool.query(
        "UPDATE voice_sessions SET ended_at = now() WHERE room_name = $1 AND ended_at IS NULL",
        [parsed.data.room],
      );
      reply.send({ ok: true });
    },
  );

  // Spec 13.1: hub streams message.final and approval.requested events to the gateway.
  server.get(
    "/internal/voice/events",
    { websocket: true, preHandler: [requireInternalToken(internalToken)] },
    (socket, request) => {
      const query = request.query as { agentId?: unknown } | undefined;
      const agentId = query !== undefined && typeof query.agentId === "string" ? query.agentId : "";
      if (!z.string().uuid().safeParse(agentId).success) {
        socket.close(1008, "agentId is required");
        return;
      }
      const unsubscribe = eventPipeline.subscribeVoice(agentId, (stored) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(stored.event));
      });
      socket.on("close", unsubscribe);
      socket.on("error", unsubscribe);
    },
  );
}

// ------------------------------------------------------- internal alerts
// Spec 15.4: Alertmanager posts alerts to /internal/alerts (bearer INTERNAL_TOKEN).
// The hub writes an audit row (alert.firing / alert.resolved) and fans the alert
// out to dashboard subscribers as a WebSocket frame with t = "alert".
export function registerAlertsInternalRoutes(
  server: FastifyInstance,
  pool: Pool,
  alerts: AlertsManager,
  internalToken: string,
): void {
  server.post<{ Body: { alertname?: unknown; severity?: unknown; status?: unknown; summary?: unknown; startedAt?: unknown; alertId?: unknown; resolvedAt?: unknown } }>(
    "/internal/alerts",
    { preHandler: [requireInternalToken(internalToken)] },
    async (request, reply) => {
      request.log.info({ step: "alerts-handler" }, "alerts handler entered");
      const schema = z.object({
        alertname: z.string().min(1),
        severity: z.string().min(1),
        status: z.enum(["firing", "resolved"]),
        summary: z.string().min(1),
        startedAt: z.string().datetime(),
        alertId: z.string().optional(),
        resolvedAt: z.string().datetime().nullable().optional(),
      });
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) {
        reply.code(400).send(problem("invalid_request", "alertname, severity, status, summary and startedAt are required", 400));
        return;
      }
      const { alertname, severity, status, summary, startedAt, alertId, resolvedAt } = parsed.data;
      const id = alertId ?? randomUUID();
      const action = status === "firing" ? "alert.firing" : "alert.resolved";
      await auditLog(pool, "system", action, undefined, {
        alertname,
        severity,
        summary,
        startedAt,
        resolvedAt,
      });
      if (status === "firing") {
        alerts.setAlert({ alertId: id, alertname, severity, status, summary, startedAt, resolvedAt: null });
      } else {
        alerts.resolveAlert(id);
      }
      reply.send({ ok: true });
    },
  );
}
