import { ConnectorFrameSchema, type AgentEvent, type ConnectorFrame } from "../../shared/src/schemas.js";
import WebSocket from "ws";
import type { Sequencer } from "./sequencer.js";
import type { ToolPolicy } from "../../shared/src/policy-engine.js";

export interface ConnectorClientOptions {
  url: string;
  token: string;
  connectorVersion: string;
  kind: string;
  capabilities: string[];
  sequencer: Sequencer;
  /** Invoked on the first `ready` frame with the expected agent sequence. */
  onReady?: (expectedAgentSeq: number) => void;
  onPolicies?: (policies: ToolPolicy[]) => void;
}

const reconnectDelays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const;

export class ConnectorClient {
  private stopped = true;
  private connection: WebSocket | undefined;
  private runPromise: Promise<void> | undefined;
  private flushTimer: NodeJS.Timeout | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private resolveReconnect: (() => void) | undefined;
  private resolveFirstReady: (() => void) | undefined;
  private rejectFirstReady: ((error: Error) => void) | undefined;
  private firstReady = false;
  private nextSendSeq = 1;
  private firstReadySeq: number | undefined;
  private commandHandler: ((command: Extract<ConnectorFrame, { t: "command" }>['command']) => void) | undefined;
  private readonly approvalWaiters = new Map<string, {
    request: Extract<ConnectorFrame, { t: "approval_request" }>['request'];
    resolve: (decision: "approved" | "denied") => void;
  }>();

  constructor(private readonly options: ConnectorClientOptions) {}

  start(): Promise<void> {
    if (this.runPromise) return Promise.resolve();
    this.stopped = false;
    const ready = new Promise<void>((resolve, reject) => {
      this.resolveFirstReady = resolve;
      this.rejectFirstReady = reject;
    });
    this.runPromise = this.run();
    return ready;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const waiter of this.approvalWaiters.values()) waiter.resolve("denied");
    this.approvalWaiters.clear();
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushTimer = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.resolveReconnect?.();
    this.resolveReconnect = undefined;
    this.connection?.close(1000, "connector stopping");
    await this.runPromise;
    this.runPromise = undefined;
    this.connection = undefined;
    if (!this.firstReady) this.rejectFirstReady?.(new Error("Connector stopped before becoming ready"));
  }

  onCommand(handler: (command: Extract<ConnectorFrame, { t: "command" }>['command']) => void): void {
    this.commandHandler = handler;
  }

  sendResult(commandId: string, status: "accepted" | "rejected" | "done", detail?: string): void {
    this.send({ t: "result", result: { commandId, status, ...(detail !== undefined ? { detail } : {}) } });
  }

  sendEvents(events: AgentEvent[]): void {
    if (events.length === 0) return;
    this.send({ t: "events", events });
  }

  requestApproval(request: Extract<ConnectorFrame, { t: "approval_request" }>['request']): Promise<"approved" | "denied"> {
    return new Promise((resolve) => {
      this.approvalWaiters.set(request.approvalId, { request, resolve });
      if (!this.send({ t: "approval_request", request })) {
        this.approvalWaiters.delete(request.approvalId);
        resolve("denied");
      }
    });
  }

  private async run(): Promise<void> {
    let attempt = 0;
    while (!this.stopped) {
      await this.connectOnce();
      if (this.stopped) break;
      const baseDelay = reconnectDelays[Math.min(attempt, reconnectDelays.length - 1)] ?? 30_000;
      const jitteredDelay = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
      await new Promise<void>((resolve) => {
        this.resolveReconnect = resolve;
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = undefined;
          this.resolveReconnect = undefined;
          resolve();
        }, jitteredDelay);
      });
      attempt += 1;
    }
  }

  private connectOnce(): Promise<void> {
    return new Promise((resolve) => {
      const socket = new WebSocket(this.options.url, {
        headers: { Authorization: `Bearer ${this.options.token}` },
        maxPayload: 1024 * 1024,
      });
      this.connection = socket;
      let completed = false;

      const finish = (): void => {
        if (completed) return;
        completed = true;
        if (this.flushTimer) clearInterval(this.flushTimer);
        this.flushTimer = undefined;
        resolve();
      };

      socket.on("open", () => {
        this.send({
          t: "hello",
          connectorVersion: this.options.connectorVersion,
          kind: this.options.kind,
          capabilities: this.options.capabilities,
          lastAckedAgentSeq: this.options.sequencer.lastAckedAgentSeq,
        });
      });
      socket.on("message", (data) => {
        void this.handleMessage(data.toString()).catch(() => socket.close(1011, "invalid connector state"));
      });
      socket.on("error", () => {
        socket.terminate();
        finish();
      });
      socket.on("close", finish);
    });
  }

  private async handleMessage(raw: string): Promise<void> {
    const frame = ConnectorFrameSchema.parse(JSON.parse(raw));
    if (frame.t === "ready") {
      this.nextSendSeq = frame.expectedAgentSeq;
      if (this.firstReadySeq === undefined) this.firstReadySeq = frame.expectedAgentSeq;
      if (!this.firstReady) {
        this.firstReady = true;
        this.resolveFirstReady?.();
        this.options.onReady?.(frame.expectedAgentSeq);
      }
      for (const waiter of this.approvalWaiters.values()) this.send({ t: "approval_request", request: waiter.request });
      await this.flushEvents();
      if (!this.flushTimer) this.flushTimer = setInterval(() => void this.flushEvents(), 50);
      return;
    }
    if (frame.t === "ack") {
      await this.options.sequencer.acknowledge(frame.upToAgentSeq);
      this.nextSendSeq = Math.max(this.nextSendSeq, frame.upToAgentSeq + 1);
      await this.flushEvents();
      return;
    }
    if (frame.t === "reject") {
      if (frame.code === "gap") this.nextSendSeq = frame.expectedAgentSeq;
      await this.flushEvents();
      return;
    }
    if (frame.t === "ping") this.send({ t: "pong" });
    if (frame.t === "command") {
      if (frame.command.type === "approval_decision") {
        const approvalId = frame.command.payload.approvalId;
        const decision = frame.command.payload.decision;
        if (typeof approvalId === "string" && (decision === "approved" || decision === "denied")) {
          this.approvalWaiters.get(approvalId)?.resolve(decision);
          this.approvalWaiters.delete(approvalId);
        }
      }
      this.commandHandler?.(frame.command);
    }
    if (frame.t === "policies") this.options.onPolicies?.(frame.policies);
  }

  private async flushEvents(): Promise<void> {
    const socket = this.connection;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const events: AgentEvent[] = this.options.sequencer.eventsFrom(this.nextSendSeq, 100);
    if (events.length === 0) return;
    this.send({ t: "events", events });
    this.nextSendSeq = (events.at(-1)?.agentSeq ?? this.nextSendSeq - 1) + 1;
  }

  private send(frame: ConnectorFrame): boolean {
    if (this.connection?.readyState !== WebSocket.OPEN) return false;
    this.connection.send(JSON.stringify(frame));
    return true;
  }

}
