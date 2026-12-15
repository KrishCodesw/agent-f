import type { Pool, QueryResultRow } from "pg";
import WebSocket from "ws";
import {
  AgentEventSchema,
  DashboardFrameSchema,
  HubEventSchema,
} from "../../shared/src/schemas.js";
import type { EventMetrics, StoredEvent } from "./event-pipeline.js";
import { AlertsManager, type Alert } from "./alerts.js";

interface ReplayRow extends QueryResultRow {
  seq: string | number;
  event_id: string;
  agent_id: string;
  agent_seq: string | number | null;
  source: string;
  session_id: string | null;
  task_id: string | null;
  type: string;
  ts: Date | string;
  payload: Record<string, unknown>;
}

interface HeadRow extends QueryResultRow {
  head_seq: string | number;
}

interface QueuedFrame {
  value: object;
  committedAt?: number;
}

interface DashboardConnection {
  socket: WebSocket;
  queue: QueuedFrame[];
  pending: StoredEvent[];
  seenSeq: Set<number>;
  ready: boolean;
  sending: boolean;
  closed: boolean;
  pingTimer: NodeJS.Timeout | undefined;
}

const MAX_REPLAY_EVENTS = 10_000;
const MAX_SOCKET_QUEUE = 5_000;

export class DashboardBroadcaster {
  private readonly clients = new Set<DashboardConnection>();
  private alertsManager: AlertsManager | undefined;

  constructor(
    private readonly pool: Pool,
    private readonly metrics: EventMetrics,
  ) {}

  connect(socket: WebSocket): void {
    const client: DashboardConnection = {
      socket,
      queue: [],
      pending: [],
      seenSeq: new Set(),
      ready: false,
      sending: false,
      closed: false,
      pingTimer: undefined,
    };
    this.clients.add(client);
    this.metrics.wsConnections.inc({ kind: "dashboard" });
    socket.on("message", (data) => void this.onMessage(client, data.toString()));
    socket.on("close", () => this.remove(client));
    socket.on("error", () => this.remove(client));
    client.pingTimer = setInterval(() => this.enqueue(client, { value: { t: "ping" } }), 20_000);
  }

  publish(event: StoredEvent): void {
    for (const client of this.clients) {
      if (!client.ready) {
        client.pending.push(event);
        if (client.pending.length > MAX_SOCKET_QUEUE) this.resyncAndClose(client);
        continue;
      }
      this.queueEvent(client, event);
    }
  }

  subscribeAlerts(alertsManager: AlertsManager): void {
    this.alertsManager = alertsManager;
    alertsManager.subscribe((current) => this.broadcastAlerts(current));
  }

  private broadcastAlerts(alerts: Alert[]): void {
    const frame: QueuedFrame = { value: { t: "alert", alerts } };
    for (const client of this.clients) {
      if (client.ready) this.enqueue(client, frame);
    }
  }

  closeAll(): void {
    for (const client of this.clients) client.socket.close(1001, "hub stopping");
  }

  private async onMessage(client: DashboardConnection, raw: string): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      client.socket.close(1008, "invalid dashboard frame");
      return;
    }
    const parsed = DashboardFrameSchema.safeParse(value);
    if (!parsed.success) {
      client.socket.close(1008, "invalid dashboard frame");
      return;
    }
    if (parsed.data.t === "pong") return;
    if (parsed.data.t === "ping") {
      this.enqueue(client, { value: { t: "pong" } });
      return;
    }
    if (parsed.data.t !== "hello" || client.ready) {
      client.socket.close(1008, "expected hello");
      return;
    }
    await this.replay(client, parsed.data.lastSeq).catch(() => client.socket.close(1011, "dashboard replay failed"));
  }

  private async replay(client: DashboardConnection, lastSeq: number): Promise<void> {
    const replay = await this.pool.query<ReplayRow>(
      `SELECT seq, event_id, agent_id, agent_seq, source, session_id, task_id, type, ts, payload
       FROM events WHERE seq > $1 ORDER BY seq LIMIT $2`,
      [lastSeq, MAX_REPLAY_EVENTS + 1],
    );
    const head = await this.pool.query<HeadRow>(
      "SELECT COALESCE(MAX(seq), 0)::text AS head_seq FROM events",
    );
    const events = replay.rows.map((row) => this.fromRow(row));
    const replayedThrough = events.at(-1)?.seq ?? lastSeq;
    const headSeq = Math.max(Number(head.rows[0]?.head_seq ?? 0), replayedThrough);
    this.enqueue(client, {
      value: { t: "welcome", headSeq, serverTime: new Date().toISOString() },
    });

    if (events.length > MAX_REPLAY_EVENTS) {
      this.enqueue(client, { value: { t: "resync", reason: "replay_limit" } });
      client.ready = true;
      return;
    }

    for (const event of events) this.queueEvent(client, { ...event, committedAt: 0 });
    client.ready = true;
    if (this.alertsManager) this.enqueue(client, { value: { t: "alert", alerts: this.alertsManager.firing() } });
    const pending = client.pending.splice(0).filter((event) => event.seq > replayedThrough);
    pending.sort((left, right) => left.seq - right.seq);
    for (const event of pending) this.queueEvent(client, event);
  }

  private fromRow(row: ReplayRow): StoredEvent {
    const event = {
      schemaVersion: 1,
      eventId: row.event_id,
      agentId: row.agent_id,
      agentSeq: row.source === "hub" ? null : Number(row.agent_seq),
      ...(row.source === "hub" ? { source: "hub" as const } : {}),
      sessionId: row.session_id,
      taskId: row.task_id,
      type: row.type,
      ts: new Date(row.ts).toISOString(),
      payload: row.payload,
    };
    const parsedEvent = row.source === "hub"
      ? HubEventSchema.parse(event)
      : AgentEventSchema.parse(event);
    return { seq: Number(row.seq), event: parsedEvent, committedAt: 0 };
  }

  private queueEvent(client: DashboardConnection, event: StoredEvent): void {
    if (client.seenSeq.has(event.seq)) return;
    client.seenSeq.add(event.seq);
    if (client.seenSeq.size > MAX_SOCKET_QUEUE * 2) {
      const oldest = Math.min(...client.seenSeq);
      client.seenSeq.delete(oldest);
    }
    this.enqueue(client, {
      value: { t: "event", seq: event.seq, event: event.event },
      ...(event.committedAt > 0 ? { committedAt: event.committedAt } : {}),
    });
  }

  private enqueue(client: DashboardConnection, frame: QueuedFrame): void {
    if (client.closed) return;
    if (client.queue.length >= MAX_SOCKET_QUEUE) {
      this.resyncAndClose(client);
      return;
    }
    client.queue.push(frame);
    this.drain(client);
  }

  private drain(client: DashboardConnection): void {
    if (client.sending || client.closed || client.queue.length === 0) return;
    if (client.socket.readyState !== WebSocket.OPEN) return;
    const frame = client.queue.shift();
    if (!frame) return;
    client.sending = true;
    client.socket.send(JSON.stringify(frame.value), (error) => {
      client.sending = false;
      if (error) {
        client.socket.close(1011, "dashboard write failed");
        this.remove(client);
        return;
      }
      if (frame.committedAt) {
        this.metrics.eventFanoutSeconds.observe((Date.now() - frame.committedAt) / 1000);
      }
      this.drain(client);
    });
  }

  private resyncAndClose(client: DashboardConnection): void {
    if (client.closed) return;
    client.queue.length = 0;
    client.pending.length = 0;
    if (client.socket.readyState === WebSocket.OPEN) {
      client.socket.send(JSON.stringify({ t: "resync", reason: "socket_queue_full" }), () => {
        client.socket.close(4000, "dashboard queue full");
      });
    } else {
      client.socket.close(4000, "dashboard queue full");
    }
    this.remove(client);
  }

  private remove(client: DashboardConnection): void {
    if (client.closed) return;
    client.closed = true;
    if (client.pingTimer) clearInterval(client.pingTimer);
    client.pingTimer = undefined;
    this.clients.delete(client);
    this.metrics.wsConnections.dec({ kind: "dashboard" });
  }
}
