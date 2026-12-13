import type { AgentEvent, ApprovalRequestedPayload } from "./schemas.js";

export interface AgentAdapter {
  readonly agentId: string;
  start(): Promise<void>;
  startTask(taskId: string, prompt: string): Promise<void>;
  sendMessage(text: string): Promise<void>;
  interrupt(taskId: string): Promise<void>;
  decide(approvalId: string, decision: "approved" | "denied", decidedBy?: string | null): Promise<void>;
  stop(): Promise<void>;
  onEvent(handler: (event: Omit<AgentEvent, "agentSeq">) => void): void;
  onApprovalRequest(
    handler: (request: ApprovalRequestedPayload) => Promise<"approved" | "denied">,
  ): void;
}
