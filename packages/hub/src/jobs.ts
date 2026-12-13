import type { Pool } from "pg";
import type WebSocket from "ws";
import { sendApprovalDecision } from "./approval-commands.js";
import { auditLog } from "./audit.js";
import type { EventPipeline } from "./event-pipeline.js";

export function startEventRetention(pool: Pool): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const schedule = (): void => {
    if (stopped) return;
    const now = new Date();
    const nextRun = new Date(now);
    nextRun.setUTCHours(3, 0, 0, 0);
    if (nextRun <= now) nextRun.setUTCDate(nextRun.getUTCDate() + 1);
    timer = setTimeout(() => {
      void pool.query("DELETE FROM events WHERE received_at < now() - interval '14 days'")
        .then(schedule, () => {
          if (!stopped) timer = setTimeout(schedule, 60_000);
        });
    }, nextRun.getTime() - now.getTime());
  };

  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

export async function startApprovalExpiry(
  pool: Pool,
  sockets: Map<string, WebSocket>,
  eventPipeline: EventPipeline,
): Promise<() => void> {
  const expire = async (startup: boolean): Promise<void> => {
    const result = startup
      ? await pool.query<{ id: string; agent_id: string; task_id: string | null }>(
        "UPDATE approvals SET state = 'expired', decided_at = now() WHERE state = 'pending' RETURNING id, agent_id, task_id",
      )
      : await pool.query<{ id: string; agent_id: string; task_id: string | null }>(
        "UPDATE approvals SET state = 'expired', decided_at = now() WHERE state = 'pending' AND expires_at <= now() RETURNING id, agent_id, task_id",
      );
    for (const approval of result.rows) {
      await auditLog(pool, "system", "approval_expire", approval.id, { agent_id: approval.agent_id });
      await eventPipeline.recordApprovalDecided(approval.agent_id, approval.task_id, {
        approvalId: approval.id,
        decision: "denied",
        decidedBy: null,
      });
      const socket = sockets.get(approval.agent_id);
      if (socket) await sendApprovalDecision(pool, socket, approval.agent_id, approval.id, "denied", null);
    }
  };
  await expire(true);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const run = async (): Promise<void> => {
    if (stopped) return;
    await expire(false).catch(() => undefined);
    if (!stopped) timer = setTimeout(() => void run(), 5_000);
  };
  timer = setTimeout(() => void run(), 5_000);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
