import type { AgentEvent, ApprovalRequestedPayload } from "./schemas.js";
import type { ToolPolicy } from "./policy-engine.js";

export interface AgentAdapter {
  readonly agentId: string;
  start(): Promise<void>;
  startTask(taskId: string, prompt: string): Promise<void>;
  sendMessage(text: string): Promise<void>;
  interrupt(taskId: string): Promise<void>;
  decide(approvalId: string, decision: "approved" | "denied", decidedBy?: string | null): Promise<void>;
  setPolicies(policies: ToolPolicy[]): void;
  stop(): Promise<void>;
  onEvent(handler: (event: Omit<AgentEvent, "agentSeq">) => void): void;
  onApprovalRequest(
    handler: (request: ApprovalRequestedPayload, taskId: string | null) => Promise<"approved" | "denied">,
  ): void;
}
