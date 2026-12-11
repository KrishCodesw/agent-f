import { Pool } from "pg";

export type AuditActor = "operator" | "agent" | "system";

export async function auditLog(
  pool: Pool,
  actorKind: AuditActor,
  action: string,
  target?: string,
  detail: Record<string, unknown> = {},
  actorId?: string | null,
): Promise<void> {
  await pool.query(
    `INSERT INTO audit_log (actor_kind, actor_id, action, target, detail)
     VALUES ($1, $2, $3, $4, $5)`,
    [actorKind, actorId ?? null, action, target ?? null, JSON.stringify(detail)],
  );
}
