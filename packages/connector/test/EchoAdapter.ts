import type { AgentEvent, ApprovalRequestedPayload } from "../../shared/src/schemas.js";
import type { AgentAdapter } from "../../shared/src/agent-adapter.js";
import type { ConnectorClient } from "../src/client.js";
import type { Sequencer } from "../src/sequencer.js";
import type { ToolPolicy } from "../../shared/src/policy-engine.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class EchoAdapter implements AgentAdapter {
  readonly agentId: string;
  private readonly client: ConnectorClient;
  private readonly sequencer: Sequencer;
  private taskId: string | undefined;
  private running = false;
  private startInvocations = 0;
  private readonly receivedCommandIds = new Set<string>();
  private silentNext = false;

  /** Test-only: the next command is processed but no result is sent (simulates a lost reply). */
  silentNextCommand(): void {
    this.silentNext = true;
  }

  /** Test-only: number of times startTask was actually invoked (deduped by commandId). */
  get startCount(): number {
    return this.startInvocations;
  }
  private eventHandlers: Array<(event: Omit<AgentEvent, "agentSeq">) => void> = [];
  private approvalHandler: ((request: ApprovalRequestedPayload, taskId: string | null) => Promise<"approved" | "denied">) | undefined;

  constructor(agentId: string, client: ConnectorClient, sequencer: Sequencer) {
    this.agentId = agentId;
    this.client = client;
    this.sequencer = sequencer;
  }

  async start(): Promise<void> {
    await this.sequencer.append([
      {
        schemaVersion: 1,
        eventId: crypto.randomUUID(),
        agentId: this.agentId,
        sessionId: null,
        taskId: null,
        type: "agent.online",
        ts: new Date().toISOString(),
        payload: { version: "echo-1", capabilities: ["filesystem"] },
      },
    ]);
  }

  async startTask(taskId: string, prompt: string): Promise<void> {
    if (this.running) throw new Error("agent_busy");
    this.running = true;
    this.taskId = taskId;
    this.startInvocations += 1;
    await this.sequencer.append([
      {
        schemaVersion: 1,
        eventId: crypto.randomUUID(),
        agentId: this.agentId,
        sessionId: null,
        taskId,
        type: "task.started",
        ts: new Date().toISOString(),
        payload: { prompt },
      },
    ]);
    void this.runEcho(taskId, prompt);
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.running || !this.taskId) throw new Error("no_running_task");
    await this.sequencer.append([
      {
        schemaVersion: 1,
        eventId: crypto.randomUUID(),
        agentId: this.agentId,
        sessionId: null,
        taskId: this.taskId,
        type: "message.chunk",
        ts: new Date().toISOString(),
        payload: { role: "assistant", text },
      },
    ]);
  }

  async interrupt(taskId: string): Promise<void> {
    if (this.running && this.taskId === taskId) {
      this.running = false;
      await this.sequencer.append([
        {
          schemaVersion: 1,
          eventId: crypto.randomUUID(),
          agentId: this.agentId,
          sessionId: null,
          taskId,
          type: "task.finished",
          ts: new Date().toISOString(),
          payload: { outcome: "cancelled", summary: "interrupted", costUsd: 0, durationMs: 0 },
        },
      ]);
    }
  }

  async decide(approvalId: string, decision: "approved" | "denied"): Promise<void> {
    void approvalId;
    void decision;
    // EchoAdapter never emits approval requests; this is a no-op.
  }

  setPolicies(_policies: ToolPolicy[]): void {
    // EchoAdapter has no tool policy enforcement; this is a no-op.
    void _policies;
  }

  async stop(): Promise<void> {
    this.running = false;
  }

  onEvent(handler: (event: Omit<AgentEvent, "agentSeq">) => void): void {
    this.eventHandlers.push(handler);
  }

  onApprovalRequest(
    handler: (request: ApprovalRequestedPayload, taskId: string | null) => Promise<"approved" | "denied">,
  ): void {
    this.approvalHandler = handler;
  }

  /** Test-only: feed a command to the adapter as if it arrived over the socket. */
  async feedCommand(command: {
    commandId: string;
    type: "start_task" | "send_message" | "interrupt" | "stop_session" | "approval_decision";
    payload: Record<string, unknown>;
  }): Promise<void> {
    // At-least-once delivery: ignore a repeated commandId (keep the last 1,000).
    if (this.receivedCommandIds.has(command.commandId)) {
      if (!this.silentNext) this.client.sendResult(command.commandId, "accepted");
      this.silentNext = false;
      return;
    }
    this.receivedCommandIds.add(command.commandId);
    if (this.receivedCommandIds.size > 1_000) {
      // drop oldest entries to bound the cache
      for (const id of this.receivedCommandIds) {
        this.receivedCommandIds.delete(id);
        break;
      }
    }
    let ok = true;
    try {
      if (command.type === "start_task") {
        await this.startTask(command.payload.taskId as string, command.payload.prompt as string);
      } else if (command.type === "send_message") {
        await this.sendMessage(command.payload.text as string);
      } else if (command.type === "interrupt") {
        await this.interrupt(command.payload.taskId as string);
      }
    } catch {
      ok = false;
    }
    if (!this.silentNext) this.client.sendResult(command.commandId, ok ? "accepted" : "rejected");
    this.silentNext = false;
  }

  private async runEcho(taskId: string, prompt: string): Promise<void> {
    try {
      const chunks = [`Echo: ${prompt}`, " part two", " part three"];
      for (const text of chunks) {
        if (!this.running) break;
        await sleep(400);
        await this.sequencer.append([
          {
            schemaVersion: 1,
            eventId: crypto.randomUUID(),
            agentId: this.agentId,
            sessionId: null,
            taskId,
            type: "message.chunk",
            ts: new Date().toISOString(),
            payload: { role: "assistant", text },
          },
        ]);
      }
      if (this.running) {
        await this.sequencer.append([
          {
            schemaVersion: 1,
            eventId: crypto.randomUUID(),
            agentId: this.agentId,
            sessionId: null,
            taskId,
            type: "task.finished",
            ts: new Date().toISOString(),
            payload: { outcome: "succeeded", summary: "echo done", costUsd: 0, durationMs: 150 },
          },
        ]);
      }
    } finally {
      this.running = false;
    }
  }
}
