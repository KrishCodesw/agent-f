import { readFile, writeFile } from "node:fs/promises";
import { type AgentEvent } from "./schemas.js";
import type { AgentAdapter } from "./agent-adapter.js";
import { PolicyEngine, type ToolPolicy } from "./policy-engine.js";
import { query, type SDKMessage, type SDKResultSuccess, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

export type { SDKMessage };

const NO_API_KEY = "no_api_key";
// Long text is truncated so emitted events stay under the sequencer's
// 64 KB payload limit (spec 7 / sequencer.ts).
const MAX_TEXT_CHARS = 4096;

function now(): string {
  return new Date().toISOString();
}

function truncateText(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_TEXT_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_TEXT_CHARS), truncated: true };
}

function previewApprovalInput(input: Record<string, unknown>): unknown {
  const serialized = JSON.stringify(input);
  if (serialized.length <= 8_000) return input;
  return { preview: serialized.slice(0, 8_000), truncated: true };
}

function makeEvent(agentId: string, taskId: string | null, type: string, payload: Record<string, unknown>): Omit<AgentEvent, "agentSeq"> {
  return {
    schemaVersion: 1,
    eventId: crypto.randomUUID(),
    agentId,
    sessionId: null,
    taskId,
    type,
    ts: now(),
    payload,
  };
}

export function mapSDKMessage(agentId: string, taskId: string | null, message: SDKMessage): Omit<AgentEvent, "agentSeq">[] {
  const events: Omit<AgentEvent, "agentSeq">[] = [];
  switch (message.type) {
    case "assistant": {
      const content = message.message.content;
      const blocks = Array.isArray(content) ? content : [content];
      let fullText = "";
      for (const block of blocks) {
        if (block.type === "text") {
          fullText += block.text;
          events.push(makeEvent(agentId, taskId, "message.chunk", { role: "assistant", text: block.text }));
        } else if (block.type === "tool_use") {
          const input = typeof block.input === "string" ? truncateText(block.input).text : block.input;
          events.push(makeEvent(agentId, taskId, "tool.call", {
            callId: block.id,
            name: block.name,
            input,
            truncated: typeof block.input === "string" && block.input.length > MAX_TEXT_CHARS,
          }));
        }
      }
      const finalText = truncateText(fullText);
      if (finalText.text.length > 0 || finalText.truncated) {
        events.push(makeEvent(agentId, taskId, "message.final", {
          role: "assistant",
          text: finalText.text,
          truncated: finalText.truncated,
        }));
      }
      break;
    }
    case "user": {
      const content = message.message.content;
      const blocks = Array.isArray(content) ? content : [];
      for (const block of blocks) {
        if (typeof block !== "string" && block.type === "tool_result") {
          const output = typeof block.content === "string" ? block.content : JSON.stringify(block.content);
          const { text, truncated } = truncateText(output);
          events.push(makeEvent(agentId, taskId, "tool.result", {
            callId: block.tool_use_id,
            ok: block.is_error !== true,
            outputPreview: text,
            truncated,
          }));
        }
      }
      break;
    }
    case "result": {
      const result = message as SDKResultSuccess;
      const outcome = result.subtype === "success" ? "succeeded" : "failed";
      events.push(makeEvent(agentId, taskId, "task.finished", {
        outcome,
        summary: result.result,
        costUsd: result.total_cost_usd,
        durationMs: result.duration_ms,
      }));
      break;
    }
    default:
      // ignore other SDK message types
      break;
  }
  return events;
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly agentId: string;
  private readonly workspace: string;
  private readonly model: string;
  private readonly sessionIdFile: string | undefined;
  private approvalRequestHandler: ((request: { approvalId: string; tool: string; input: unknown; reason: string; expiresAt: string }, taskId?: string) => Promise<"approved" | "denied">) | undefined;
  private readonly eventHandlers = new Array<(event: Omit<AgentEvent, "agentSeq">) => void>();
  private query: ReturnType<typeof query> | undefined;
  private abortController: AbortController | undefined;
  private sessionId: string | undefined;
  private running = false;
  private started = false;
  private offline = false;
  private offlineReason = "";
  private readonly policyEngine = new PolicyEngine();

  constructor(
    agentId: string,
    opts: {
      workspace: string;
      model: string;
      sessionIdFile?: string;
      onApprovalRequest?: (request: { approvalId: string; tool: string; input: unknown; reason: string; expiresAt: string }, taskId?: string) => Promise<"approved" | "denied">;
    },
  ) {
    this.agentId = agentId;
    this.workspace = opts.workspace;
    this.model = opts.model;
    this.sessionIdFile = opts.sessionIdFile;
    this.approvalRequestHandler = opts.onApprovalRequest;
  }

  async start(): Promise<void> {
    if (!process.env.ANTHROPIC_API_KEY) {
      this.offline = true;
      this.offlineReason = NO_API_KEY;
      this.emit(makeEvent(this.agentId, null, "error", { code: NO_API_KEY, message: "ANTHROPIC_API_KEY is not set", retryable: false }));
      return;
    }
    this.started = true;
    // Restore a persisted session id so a resumed query continues the existing
    // conversation after a runner restart (spec 10.2 item 4).
    if (this.sessionIdFile) {
      try {
        const persisted = (await readFile(this.sessionIdFile, "utf8")).trim();
        if (persisted) this.sessionId = persisted;
      } catch {
        // no persisted session yet; start fresh
      }
    }
    this.emit(makeEvent(this.agentId, null, "agent.online", { version: "claude-code-0.3.346", capabilities: ["filesystem", "bash", "mcp"] }));
  }

  async startTask(taskId: string, prompt: string): Promise<void> {
    if (this.offline) throw new Error("offline: " + this.offlineReason);
    if (this.running) throw new Error("agent_busy");
    this.running = true;

    this.abortController = new AbortController();

    const options: {
      cwd: string;
      permissionMode: "default";
      model: string;
      abortController: AbortController;
      canUseTool: (toolName: string, input: Record<string, unknown>) => Promise<{ behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message: string }>;
    } & { resume?: string } = {
      cwd: this.workspace,
      permissionMode: "default",
      model: this.model,
      abortController: this.abortController,
      canUseTool: async (toolName: string, input: Record<string, unknown>) => {
        return this.canUseTool(toolName, input, taskId);
      },
    };
    if (this.sessionId) options.resume = this.sessionId;

    this.query = query({ prompt, options });

    this.emit(makeEvent(this.agentId, taskId, "task.started", { prompt }));

    // Read the SDK response in the background so startTask() returns as soon
    // as the task is started (the hub acknowledges immediately). Errors are
    // emitted as error events, never as unhandled rejections.
    void this.drainQuery(taskId);
  }

  private async drainQuery(taskId: string): Promise<void> {
    try {
      if (!this.query) return;
      for await (const message of this.query) {
        this.handleMessage(message, taskId);
      }
    } catch (error) {
      this.emit(makeEvent(this.agentId, taskId, "error", {
        code: "query_error",
        message: error instanceof Error ? error.message : String(error),
        retryable: false,
      }));
    } finally {
      this.running = false;
    }
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.running || !this.query) throw new Error("no_running_task");
    void this.query.streamInput([{ type: "user", message: { role: "user", content: text } }] as unknown as AsyncIterable<SDKUserMessage>);
  }

  async interrupt(taskId: string): Promise<void> {
    void taskId;
    if (!this.running || !this.query || !this.abortController) return;
    await this.query.interrupt();
    await Promise.race([
      new Promise<void>((resolve) => {
        const iter = this.query as unknown as AsyncGenerator<SDKMessage>;
        iter.return(undefined).then(() => resolve(), () => resolve());
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
    ]);
    if (this.running) {
      this.abortController.abort();
    }
  }

  async decide(approvalId: string, decision: "approved" | "denied", decidedBy: string | null = null): Promise<void> {
    void approvalId;
    void decision;
    void decidedBy;
  }

  setPolicies(policies: ToolPolicy[]): void {
    this.policyEngine.replace(policies);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.started = false;
    if (this.query) {
      try { this.query.close(); } catch { /* ignore */ }
      this.query = undefined;
    }
    if (this.abortController) {
      try { this.abortController.abort(); } catch { /* ignore */ }
      this.abortController = undefined;
    }
  }

  onEvent(handler: (event: Omit<AgentEvent, "agentSeq">) => void): void {
    this.eventHandlers.push(handler);
  }

  onApprovalRequest(handler: (request: { approvalId: string; tool: string; input: unknown; reason: string; expiresAt: string }, taskId?: string) => Promise<"approved" | "denied">): void {
    this.approvalRequestHandler = handler;
  }

  private emit(event: Omit<AgentEvent, "agentSeq">): void {
    for (const handler of this.eventHandlers) {
      try { handler(event); } catch { /* handler errors must not stop the adapter */ }
    }
  }

  private async canUseTool(toolName: string, input: Record<string, unknown>, taskId: string): Promise<{ behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message: string }> {
    const decision = this.policyEngine.evaluate(this.agentId, toolName);
    if (decision === "allow") return { behavior: "allow", updatedInput: input };
    if (decision === "deny") return { behavior: "deny", message: "Denied by policy" };
    if (!this.approvalRequestHandler) return { behavior: "deny", message: "Approval service unavailable" };
    const approvalId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    const request = {
      approvalId,
      tool: toolName,
      input: previewApprovalInput(input),
      reason: "Tool call requires operator approval",
      expiresAt,
    };
    let decisionResult: "approved" | "denied";
    try {
      decisionResult = await this.approvalRequestHandler(request, taskId);
    } catch {
      decisionResult = "denied";
    }
    return decisionResult === "approved"
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: "Denied by operator" };
  }

  private handleMessage(message: SDKMessage, taskId: string): void {
    for (const event of mapSDKMessage(this.agentId, taskId, message)) {
      this.emit(event);
    }
    if (message.type === "result") {
      const result = message as SDKResultSuccess;
      if (result.session_id) {
        const sessionId = result.session_id;
        this.sessionId = sessionId;
        // Persist the session id so it survives a runner restart (spec 10.2 item 4).
        if (this.sessionIdFile) {
          void writeFile(this.sessionIdFile, sessionId).catch(() => undefined);
        }
      }
    }
  }
}
