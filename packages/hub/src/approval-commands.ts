import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { Pool } from "pg";
import { CommandSchema } from "../../shared/src/schemas.js";

export async function sendApprovalDecision(
  pool: Pool,
  socket: WebSocket,
  agentId: string,
  approvalId: string,
  decision: "approved" | "denied",
  decidedBy: string | null,
): Promise<boolean> {
  if (socket.readyState !== WebSocket.OPEN) return false;
  const command = CommandSchema.parse({
    schemaVersion: 1,
    commandId: randomUUID(),
    agentId,
    type: "approval_decision",
    issuedAt: new Date().toISOString(),
    issuedBy: decidedBy ?? "system",
    payload: { approvalId, decision, decidedBy },
  });
  const reserved = await pool.query(
    `UPDATE approvals SET decision_command_id = $2
     WHERE id = $1 AND state <> 'pending' AND decision_delivered_at IS NULL
     RETURNING id`,
    [approvalId, command.commandId],
  );
  if (!reserved.rowCount) return false;
  if (socket.readyState !== WebSocket.OPEN) {
    await pool.query("UPDATE approvals SET decision_command_id = NULL WHERE id = $1 AND decision_command_id = $2", [approvalId, command.commandId]);
    return false;
  }
  socket.send(JSON.stringify({ t: "command", command }), (error) => {
    if (error) void pool.query(
      "UPDATE approvals SET decision_command_id = NULL WHERE id = $1 AND decision_command_id = $2",
      [approvalId, command.commandId],
    ).catch(() => undefined);
  });
  return true;
}

export async function recordApprovalDecisionResult(
  pool: Pool,
  agentId: string,
  commandId: string,
  status: "accepted" | "rejected" | "done",
): Promise<void> {
  if (status === "accepted" || status === "done") {
    await pool.query(
      `UPDATE approvals SET decision_delivered_at = now(), decision_command_id = NULL
       WHERE decision_command_id = $1 AND agent_id = $2 AND decision_delivered_at IS NULL`,
      [commandId, agentId],
    );
  } else {
    await pool.query(
      "UPDATE approvals SET decision_command_id = NULL WHERE decision_command_id = $1 AND agent_id = $2 AND decision_delivered_at IS NULL",
      [commandId, agentId],
    );
  }
}
