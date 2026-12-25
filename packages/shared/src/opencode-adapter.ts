import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import type { AgentEvent, ApprovalRequestedPayload } from "./schemas.js";
import type { AgentAdapter } from "./agent-adapter.js";
import { truncateEventText } from "./text.js";
import {
  OpenCode,
  type OpenCodeEvent,
  type PermissionAsked,
  type SessionCreateInput,
  type SessionTextDelta,
  type SessionTextEnded,
  type SessionToolCalled,
  type SessionToolSuccess,
  type SessionToolFailed,
} from "@opencode/client";

export type { OpenCodeEvent };

// OpenCode 2.x (verified in the S0 spike). The exact spec updates are recorded
// as deviations in STATE.md:
//   env var: OPENCODE_PASSWORD (not OPENCODE_SERVER_PASSWORD)
//   health:  GET /api/info (not /api/health)
//   auth:    Basic "opencode:<password>" (not bearer)
//   interrupt: session.interrupt (not session.abort)
//   client:  @opencode/client OpenCode.make (network client vs the serve process)
const OPENCODE_PORT_MIN = 41000;
const OPENCODE_PORT_MAX = 41999;
const SERVER_START_TIMEOUT_MS = 20_000;
const STOP_GRACE_MS = 5_000; // spec 10.3 item 8
const HEALTH_POLL_INTERVAL_MS = 500;
const APPROVAL_TTL_MS = 600_000; // 10 minutes (spec 11.4 item 1)
const DEFAULT_MODEL = "opencode/deepseek-v4.1-flash-free";

const EVENT_TYPES = [
  "session.text.started",
  "session.text.delta",
  "session.text.ended",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.idle",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "permission.asked",
  "permission.replied",
] as const;

function parseModelRef(model: string): NonNullable<SessionCreateInput["model"]> | undefined {
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return undefined;
  // The SDK brands ids as strings; the runtime value is the plain pair.
  return {
    providerID: model.slice(0, slash),
    id: model.slice(slash + 1),
  } as NonNullable<SessionCreateInput["model"]>;
}

function now(): string {
  return new Date().toISOString();
}

function truncateText(text: string): { text: string; truncated: boolean } {
  return truncateEventText(text);
}

function contentToText(content: unknown): string {
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return String(part);
      })
      .join("");
  }
  return String(content ?? "");
}

function makeEvent(agentId: string, taskId: string | null, type: string, payload: Record<string, unknown>): Omit<AgentEvent, "agentSeq"> {
  return {
    schemaVersion: 1,
    eventId: randomUUID(),
    agentId,
    sessionId: null,
    taskId,
    type,
    ts: now(),
    payload,
  };
}

function tryPort(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(port));
    });
    server.on("error", () => resolve(null));
  });
}

async function findFreePort(): Promise<number> {
  for (let port = OPENCODE_PORT_MIN; port <= OPENCODE_PORT_MAX; port += 1) {
    const chosen = await tryPort(port);
    if (chosen !== null) return chosen;
  }
  throw new Error(`no free port in range ${OPENCODE_PORT_MIN}-${OPENCODE_PORT_MAX}`);
}

async function waitForHealth(port: number, password: string): Promise<{ ok: boolean; version: string | undefined }> {
  const url = `http://127.0.0.1:${port}/api/info`;
  const auth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { headers: { Authorization: auth } });
      if (response.ok) {
        const body = (await response.json()) as { version?: string };
        return { ok: true, version: body.version };
      }
    } catch {
      // server not up yet; poll again
    }
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_INTERVAL_MS));
  }
  return { ok: false, version: undefined };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Pure mapping of OpenCode session events to hub AgentEvent payloads.
// Kept pure so it can be covered by contract tests without a live server.
export function mapOpenCodeEvent(agentId: string, taskId: string | null, event: OpenCodeEvent): Omit<AgentEvent, "agentSeq">[] {
  const events: Omit<AgentEvent, "agentSeq">[] = [];
  switch (event.type) {
    case "session.text.delta": {
      const delta = (event as SessionTextDelta).data.delta;
      if (delta) {
        events.push(makeEvent(agentId, taskId, "message.chunk", { role: "assistant", text: delta }));
      }
      break;
    }
    case "session.text.ended": {
      const text = (event as SessionTextEnded).data.text;
      const { text: finalText, truncated } = truncateText(text);
      events.push(makeEvent(agentId, taskId, "message.final", {
        role: "assistant",
        text: finalText,
        truncated,
      }));
      break;
    }
    case "session.tool.called": {
      const data = (event as SessionToolCalled).data;
      events.push(makeEvent(agentId, taskId, "tool.call", {
        callId: data.id,
        name: ((data.native as { name?: string } | undefined)?.name) ?? "unknown",
        input: data.input ?? {},
        truncated: false,
      }));
      break;
    }
    case "session.tool.success": {
      const data = (event as SessionToolSuccess).data;
      const output = contentToText(data.content);
      const { text, truncated } = truncateText(output);
      events.push(makeEvent(agentId, taskId, "tool.result", {
        callId: data.id,
        ok: true,
        outputPreview: text,
        truncated,
      }));
      break;
    }
    case "session.tool.failed": {
      const data = (event as SessionToolFailed).data;
      const output = data.error?.message ?? String(data.error ?? "");
      const { text, truncated } = truncateText(output);
      events.push(makeEvent(agentId, taskId, "tool.result", {
        callId: data.id,
        ok: false,
        outputPreview: text,
        truncated,
      }));
      break;
    }
    case "session.idle":
    case "session.execution.succeeded": {
      events.push(makeEvent(agentId, taskId, "task.finished", {
        outcome: "succeeded",
        summary: "",
        costUsd: 0,
        durationMs: 0,
      }));
      break;
    }
    case "session.execution.failed": {
      events.push(makeEvent(agentId, taskId, "task.finished", {
        outcome: "failed",
        summary: "",
        costUsd: 0,
        durationMs: 0,
      }));
      break;
    }
    default:
      // permission.asked is handled via the approval handler (side effect), not
      // as a hub event; other event types are ignored.
      break;
  }
  return events;
}

export class OpenCodeAdapter implements AgentAdapter {
  readonly agentId: string;
  private readonly workspace: string;
  private readonly model: NonNullable<SessionCreateInput["model"]> | undefined;
  private approvalRequestHandler: ((request: ApprovalRequestedPayload, taskId: string | null) => Promise<"approved" | "denied">) | undefined;
  private readonly eventHandlers = new Array<(event: Omit<AgentEvent, "agentSeq">) => void>();
  private child: ChildProcess | undefined;
  private client: ReturnType<typeof OpenCode.make> | undefined;
  private sessionId: string | undefined;
  private eventsStarted = false;
  private eventStreamReady: Promise<void> | undefined;
  private markEventStreamReady: (() => void) | undefined;
  private currentTaskId: string | null = null;
  private running = false;
  private started = false;
  private offline = false;
  private offlineReason = "";

  constructor(
    agentId: string,
    opts: {
      workspace: string;
      model?: string;
      onApprovalRequest?: (request: ApprovalRequestedPayload, taskId: string | null) => Promise<"approved" | "denied">;
    },
  ) {
    this.agentId = agentId;
    this.workspace = opts.workspace;
    this.model = parseModelRef(opts.model ?? DEFAULT_MODEL);
    this.approvalRequestHandler = opts.onApprovalRequest;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    let port: number;
    try {
      port = await findFreePort();
    } catch (error) {
      this.offline = true;
      this.offlineReason = "no_free_port";
      this.emit(makeEvent(this.agentId, null, "error", { code: "no_free_port", message: String(error), retryable: false }));
      return;
    }

    // 32 random bytes, base64url. Never logged (see stdio: "ignore" below).
    const password = randomBytes(32).toString("base64url");

    this.child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: this.workspace,
      env: { ...process.env, OPENCODE_PASSWORD: password },
      // stdio is ignored so the server's printed password (and any other
      // output) can never appear in the adapter's logs.
      // shell: true is needed on Windows where opencode is a shell script.
      shell: true,
      stdio: "ignore",
    });

    this.child.on("error", (error) => {
      this.emit(makeEvent(this.agentId, null, "error", {
        code: "spawn_error",
        message: `opencode serve failed to start: ${error.message}`,
        retryable: false,
      }));
    });

    const health = await waitForHealth(port, password);
    if (!health.ok) {
      try { this.child?.kill("SIGKILL"); } catch { /* ignore */ }
      this.child = undefined;
      this.offline = true;
      this.offlineReason = "server_start_timeout";
      this.emit(makeEvent(this.agentId, null, "error", {
        code: "server_start_timeout",
        message: `opencode serve did not answer on port ${port} within ${SERVER_START_TIMEOUT_MS} ms`,
        retryable: false,
      }));
      return;
    }

    const auth = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
    this.client = OpenCode.make({
      baseUrl: `http://127.0.0.1:${port}`,
      headers: { Authorization: auth },
    });

    this.emit(makeEvent(this.agentId, null, "agent.online", {
      version: health.version ?? "opencode-2.x",
      capabilities: ["filesystem", "bash", "mcp"],
    }));
  }

  async startTask(taskId: string, prompt: string): Promise<void> {
    if (this.offline) throw new Error("offline: " + this.offlineReason);
    if (this.running) throw new Error("agent_busy");
    if (!this.client) throw new Error("not_started");

    this.running = true;
    this.currentTaskId = taskId;

    try {
      // Create a session if none is open, then reuse it for subsequent tasks.
      if (!this.sessionId) {
        const info = await this.client.session.create(this.model ? { model: this.model } : {});
        this.sessionId = info.id;
      }

      // Open the event stream once per session before sending the prompt so a
      // fast reply cannot finish before the subscription is active.
      await Promise.race([this.ensureEventStream(), delay(1_000)]);

      this.emit(makeEvent(this.agentId, taskId, "task.started", { prompt }));

      await this.client.session.prompt({ sessionID: this.sessionId, text: prompt });
    } catch (error) {
      this.running = false;
      const message = error instanceof Error ? error.message : String(error);
      this.emit(makeEvent(this.agentId, taskId, "error", {
        code: "task_start_failed",
        message,
        retryable: false,
      }));
      this.emit(makeEvent(this.agentId, taskId, "task.finished", {
        outcome: "failed",
        summary: message,
        costUsd: 0,
        durationMs: 0,
      }));
      throw error;
    }
  }

  async sendMessage(text: string): Promise<void> {
    if (!this.running || !this.sessionId || !this.client) throw new Error("no_running_task");
    await this.client.session.prompt({ sessionID: this.sessionId, text });
  }

  async interrupt(taskId: string): Promise<void> {
    void taskId;
    if (!this.running || !this.sessionId || !this.client) return;
    try { await this.client.session.interrupt({ sessionID: this.sessionId }); } catch { /* ignore */ }
    this.running = false;
  }

  async decide(approvalId: string, decision: "approved" | "denied", decidedBy?: string | null): Promise<void> {
    // The decision is applied by drainEvents when the approval handler
    // resolves (the hub's approval_decision command resolves the handler's
    // promise via the connector). Kept for interface parity with ClaudeCodeAdapter.
    void approvalId;
    void decision;
    void decidedBy;
  }

  setPolicies(_policies: { agentId?: string | null; toolPattern: string; decision: "allow" | "ask" | "deny"; priority: number }[]): void {
    // OpenCode handles permissions through its own permission.asked flow; the
    // hub's tool policies are surfaced to the operator through approval requests.
    void _policies;
  }

  async stop(): Promise<void> {
    this.running = false;
    this.started = false;
    this.sessionId = undefined;
    this.eventsStarted = false;
    this.eventStreamReady = undefined;
    this.markEventStreamReady?.();
    this.markEventStreamReady = undefined;
    this.currentTaskId = null;

    const child = this.child;
    this.child = undefined;
    if (child) {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      // Wait for the process to exit, but no longer than the grace period.
      const exited = await Promise.race([
        new Promise<boolean>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) { resolve(true); return; }
          child.once("exit", () => resolve(true));
        }),
        delay(STOP_GRACE_MS).then(() => false),
      ]);
      if (!exited) {
        // Grace period elapsed: kill it hard.
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }
    }
  }

  onEvent(handler: (event: Omit<AgentEvent, "agentSeq">) => void): void {
    this.eventHandlers.push(handler);
  }

  onApprovalRequest(handler: (request: ApprovalRequestedPayload, taskId: string | null) => Promise<"approved" | "denied">): void {
    this.approvalRequestHandler = handler;
  }

  private emit(event: Omit<AgentEvent, "agentSeq">): void {
    for (const handler of this.eventHandlers) {
      try { handler(event); } catch { /* handler errors must not stop the adapter */ }
    }
  }

  private ensureEventStream(): Promise<void> {
    if (!this.eventsStarted) {
      this.eventsStarted = true;
      this.eventStreamReady = new Promise((resolve) => {
        this.markEventStreamReady = resolve;
      });
      void this.drainEvents();
    }
    return this.eventStreamReady ?? Promise.resolve();
  }

  private async drainEvents(): Promise<void> {
    if (!this.client || !this.sessionId) {
      this.running = false;
      this.eventsStarted = false;
      this.eventStreamReady = undefined;
      this.markEventStreamReady?.();
      this.markEventStreamReady = undefined;
      return;
    }
    try {
      const iter = this.client.event.subscribe({ types: EVENT_TYPES });
      for await (const event of iter) {
        if (this.markEventStreamReady) {
          this.markEventStreamReady();
          this.markEventStreamReady = undefined;
        }
        this.handleEvent(event);
      }
    } catch (error) {
      this.emit(makeEvent(this.agentId, this.currentTaskId, "error", {
        code: "event_stream_error",
        message: error instanceof Error ? error.message : String(error),
        retryable: false,
      }));
    } finally {
      this.running = false;
      this.eventsStarted = false;
      this.eventStreamReady = undefined;
      this.markEventStreamReady?.();
      this.markEventStreamReady = undefined;
    }
  }

  private handleEvent(event: OpenCodeEvent): void {
    for (const mapped of mapOpenCodeEvent(this.agentId, this.currentTaskId, event)) {
      this.emit(mapped);
    }
    if (event.type === "permission.asked") {
      void this.handlePermissionAsked(event as PermissionAsked);
    }
    if (
      event.type === "session.idle" ||
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed"
    ) {
      this.running = false;
    }
  }

  private async handlePermissionAsked(event: PermissionAsked): Promise<void> {
    const { id: requestId, sessionID, action, resources, message } = event.data;
    const approvalId = randomUUID();
    const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS).toISOString();
    const request = {
      approvalId,
      tool: action ?? resources?.[0] ?? "unknown",
      input: {},
      reason: message ?? "Tool call requires operator approval",
      expiresAt,
    };

    let decision: "approved" | "denied";
    try {
      decision = await this.approvalRequestHandler?.(request, this.currentTaskId ?? null) ?? "denied";
    } catch {
      decision = "denied";
    }

    if (this.client && this.sessionId) {
      try {
        // "once" allows this single call; "reject" denies it.
        await this.client.permission.reply({
          sessionID: sessionID ?? this.sessionId,
          requestID: requestId,
          decision: decision === "approved" ? "once" : "reject",
        });
      } catch { /* reply failures must not stop the adapter */ }
    }
  }
}
