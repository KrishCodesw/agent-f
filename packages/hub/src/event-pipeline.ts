import { Counter, Gauge, Histogram, Registry } from "prom-client";
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { randomUUID } from "node:crypto";
import {
  AgentEventSchema,
  HubApprovalDecidedEventSchema,
  HubApprovalRequestedEventSchema,
  HubOfflineEventSchema,
  type AgentEvent,
  type ApprovalDecidedPayload,
  type ApprovalRequestedPayload,
  type HubEvent,
} from "../../shared/src/schemas.js";

export function createEventMetrics(registry: Registry) {
  return {
    eventsTotal: new Counter({
      name: "agenthub_events_total",
      help: "Events committed to the event store.",
      labelNames: ["type", "lane"],
      registers: [registry],
    }),
    droppedEventsTotal: new Counter({
      name: "agenthub_dropped_events_total",
      help: "Events not stored by the hub.",
      labelNames: ["reason"],
      registers: [registry],
    }),
    eventFanoutSeconds: new Histogram({
      name: "agenthub_event_fanout_seconds",
      help: "Time from event commit to dashboard socket write.",
      registers: [registry],
    }),
    dbWriteSeconds: new Histogram({
      name: "agenthub_db_write_seconds",
      help: "Time spent writing one event batch.",
      registers: [registry],
    }),
    dbWriteErrorsTotal: new Counter({
      name: "agenthub_db_write_errors_total",
      help: "Failed event batch writes.",
      registers: [registry],
    }),
    agents: new Gauge({
      name: "agenthub_agents",
      help: "Agents grouped by current state.",
      labelNames: ["state"],
      registers: [registry],
    }),
    wsConnections: new Gauge({
      name: "agenthub_ws_connections",
      help: "Open WebSocket connections by kind.",
      labelNames: ["kind"],
      registers: [registry],
    }),
    agentDisconnectsTotal: new Counter({
      name: "agenthub_agent_disconnects_total",
      help: "Connector disconnects by lane.",
      labelNames: ["lane"],
      registers: [registry],
    }),
    commandAckSeconds: new Histogram({
      name: "agenthub_command_ack_seconds",
      help: "Time from command dispatch to command result from the adapter.",
      labelNames: ["type", "outcome"],
      registers: [registry],
    }),
  };
}

export type EventMetrics = ReturnType<typeof createEventMetrics>;

export interface StoredEvent {
  seq: number;
  event: HubEvent;
  committedAt: number;
}

export type IngestResult =
  | { kind: "ack"; upToAgentSeq: number }
  | { kind: "reject"; code: string; expectedAgentSeq: number };

interface PendingBatch {
  events: AgentEvent[];
  resolve: (result: IngestResult) => void;
  reject: (error: Error) => void;
}

interface AgentQueue {
  pending: PendingBatch[];
  pendingCount: number;
  timer: NodeJS.Timeout | undefined;
  flushing: boolean;
}

interface AgentRow extends QueryResultRow {
  last_agent_seq: string | number;
  state: string;
  lane: string;
  last_seen_at?: Date | string | null;
}

interface InsertRow extends QueryResultRow {
  seq: string | number;
  event_id: string;
}

interface SequenceRow extends QueryResultRow {
  last_agent_seq: string | number;
}

const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_BATCH_EVENTS = 100;
const FLUSH_DELAY_MS = 20;

export class EventPipeline {
  private readonly queues = new Map<string, AgentQueue>();

  private readonly voiceSubscribers = new Map<string, Set<(event: StoredEvent) => void>>();

  constructor(
    private readonly pool: Pool,
    readonly metrics: EventMetrics,
    private readonly publish: (event: StoredEvent) => void,
  ) {}

  async refreshAgentGauge(): Promise<void> {
    const result = await this.pool.query<{ state: string; count: string }>(
      "SELECT state, count(*)::text AS count FROM agents GROUP BY state",
    );
    this.metrics.agents.reset();
    for (const row of result.rows) this.metrics.agents.set({ state: row.state }, Number(row.count));
  }

  expectedSequence(agentId: string): Promise<number> {
    return this.pool
      .query<SequenceRow>("SELECT last_agent_seq FROM agents WHERE id = $1", [agentId])
      .then((result) => Number(result.rows[0]?.last_agent_seq ?? 0) + 1);
  }

  ingest(agentId: string, rawEvents: unknown[]): Promise<IngestResult> {
    if (rawEvents.length === 0 || rawEvents.length > MAX_BATCH_EVENTS) {
      this.metrics.droppedEventsTotal.inc({ reason: "schema" });
      return Promise.resolve({ kind: "reject", code: "batch_size", expectedAgentSeq: 0 });
    }

    const events: AgentEvent[] = [];
    for (const rawEvent of rawEvents) {
      const parsed = AgentEventSchema.safeParse(rawEvent);
      if (!parsed.success || parsed.data.agentId !== agentId) {
        this.metrics.droppedEventsTotal.inc({ reason: "schema" });
        return Promise.resolve({ kind: "reject", code: "schema", expectedAgentSeq: 0 });
      }
      try {
        if (Buffer.byteLength(JSON.stringify(parsed.data.payload), "utf8") > MAX_PAYLOAD_BYTES) {
          this.metrics.droppedEventsTotal.inc({ reason: "schema" });
          return Promise.resolve({ kind: "reject", code: "schema", expectedAgentSeq: 0 });
        }
      } catch {
        this.metrics.droppedEventsTotal.inc({ reason: "schema" });
        return Promise.resolve({ kind: "reject", code: "schema", expectedAgentSeq: 0 });
      }
      events.push(parsed.data);
    }

    const queue = this.getQueue(agentId);
    return new Promise<IngestResult>((resolve, reject) => {
      queue.pending.push({ events, resolve, reject });
      queue.pendingCount += events.length;
      if (queue.pendingCount >= MAX_BATCH_EVENTS) {
        void this.flush(agentId, queue);
      } else if (!queue.timer) {
        queue.timer = setTimeout(() => void this.flush(agentId, queue), FLUSH_DELAY_MS);
      }
    });
  }

  private getQueue(agentId: string): AgentQueue {
    let queue = this.queues.get(agentId);
    if (!queue) {
      queue = { pending: [], pendingCount: 0, timer: undefined, flushing: false };
      this.queues.set(agentId, queue);
    }
    return queue;
  }

  private async flush(agentId: string, queue: AgentQueue): Promise<void> {
    if (queue.flushing) return;
    queue.flushing = true;
    if (queue.timer) clearTimeout(queue.timer);
    queue.timer = undefined;
    try {
      while (queue.pending.length > 0) {
        const group: PendingBatch[] = [];
        let count = 0;
        while (queue.pending.length > 0) {
          const next = queue.pending[0];
          if (!next || (group.length > 0 && count + next.events.length > MAX_BATCH_EVENTS)) break;
          group.push(queue.pending.shift()!);
          count += next.events.length;
        }
        queue.pendingCount -= count;
        try {
          const result = await this.persist(agentId, group.flatMap((batch) => batch.events));
          for (const batch of group) batch.resolve(result);
        } catch (error) {
          const failure = error instanceof Error ? error : new Error(String(error));
          for (const batch of group) batch.reject(failure);
        }
      }
    } finally {
      queue.flushing = false;
      if (queue.pending.length > 0) void this.flush(agentId, queue);
      else if (queue.timer) {
        clearTimeout(queue.timer);
        queue.timer = undefined;
      }
    }
  }

  private async persist(agentId: string, events: AgentEvent[]): Promise<IngestResult> {
    const startedAt = process.hrtime.bigint();
    let client: PoolClient | undefined;
    let transactionOpen = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      transactionOpen = true;
      const agentResult = await client.query<AgentRow>(
        "SELECT last_agent_seq, state, lane, last_seen_at FROM agents WHERE id = $1 FOR UPDATE",
        [agentId],
      );
      const agent = agentResult.rows[0];
      if (!agent) return await this.rollbackResult(client, "agent_missing", 0);

      let expected = Number(agent.last_agent_seq) + 1;
      const accepted: AgentEvent[] = [];
      let duplicates = 0;
      for (const event of events) {
        if (event.agentSeq < expected) {
          duplicates += 1;
          continue;
        }
        if (event.agentSeq > expected) {
          this.metrics.droppedEventsTotal.inc({ reason: "gap" });
          return await this.rollbackResult(client, "gap", expected);
        }
        accepted.push(event);
        expected += 1;
      }

      if (accepted.length > 0) await client.query("SELECT pg_advisory_xact_lock($1)", [1095193935]);

      const stored: StoredEvent[] = [];
      let finalState = agent.state;
      if (accepted.length > 0) {
        const values: unknown[] = [];
        const placeholders = accepted.map((event) => {
          const offset = values.length;
          values.push(
            "agent",
            event.eventId,
            agentId,
            event.agentSeq,
            event.sessionId,
            event.taskId,
            event.type,
            new Date(event.ts),
            JSON.stringify(event.payload),
          );
          return `(${Array.from({ length: 9 }, (_, index) => `$${offset + index + 1}`).join(",")})`;
        });
        const inserted = await client.query<InsertRow>(
          `INSERT INTO events (source, event_id, agent_id, agent_seq, session_id, task_id, type, ts, payload)
           VALUES ${placeholders.join(",")} RETURNING seq, event_id`,
          values,
        );
        const globalSeqByEventId = new Map(
          inserted.rows.map((row) => [row.event_id, Number(row.seq)]),
        );
        for (const event of accepted) {
          finalState = await this.applyStateAndTask(client, agentId, finalState, event);
          stored.push({
            seq: globalSeqByEventId.get(event.eventId) ?? 0,
            event,
            committedAt: 0,
          });
        }
        await client.query(
          "UPDATE agents SET last_agent_seq = $2, last_seen_at = now(), state = $3 WHERE id = $1",
          [agentId, expected - 1, finalState],
        );
      }

      await client.query("COMMIT");
      transactionOpen = false;
      this.metrics.dbWriteSeconds.observe(Number(process.hrtime.bigint() - startedAt) / 1e9);
      if (duplicates > 0) this.metrics.droppedEventsTotal.inc({ reason: "duplicate" }, duplicates);
      for (const { event } of stored) this.metrics.eventsTotal.inc({ type: event.type, lane: agent.lane });
      if (accepted.length > 0 && finalState !== agent.state) {
        this.metrics.agents.dec({ state: agent.state });
        this.metrics.agents.inc({ state: finalState });
      }
      const committedAt = Date.now();
      for (const event of stored) {
        this.publish({ ...event, committedAt });
        this.publishVoice({ ...event, committedAt });
      }
      return { kind: "ack", upToAgentSeq: expected - 1 };
    } catch (error) {
      this.metrics.dbWriteErrorsTotal.inc();
      if (transactionOpen && client) await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client?.release();
    }
  }

  private async rollbackResult(
    client: PoolClient,
    code: string,
    expectedAgentSeq: number,
  ): Promise<IngestResult> {
    await client.query("ROLLBACK");
    return { kind: "reject", code, expectedAgentSeq };
  }

  private async applyStateAndTask(
    client: PoolClient,
    agentId: string,
    currentState: string,
    event: AgentEvent,
  ): Promise<string> {
    const taskId = event.taskId;
    if (event.type === "task.started" && taskId) {
      await client.query(
        `UPDATE tasks SET state = 'running', started_at = COALESCE(started_at, now()),
         session_id = COALESCE($3, session_id) WHERE id = $1 AND agent_id = $2 AND state = 'queued'`,
        [taskId, agentId, event.sessionId],
      );
      return "working";
    }
    if (event.type === "task.finished" && taskId) {
      const outcome = event.payload.outcome;
      const allowedOutcome = outcome === "succeeded" || outcome === "failed" || outcome === "cancelled";
      if (allowedOutcome) {
        await client.query(
          `UPDATE tasks SET state = $3, finished_at = now(), summary = $4,
           cost_usd = $5, duration_ms = $6 WHERE id = $1 AND agent_id = $2 AND state = 'running'`,
          [taskId, agentId, outcome, event.payload.summary, event.payload.costUsd, event.payload.durationMs],
        );
      }
      return "idle";
    }
    if (event.type === "agent.online" || event.type === "task.finished") return "idle";
    if (event.type === "approval.requested") return "waiting_approval";
    if (event.type === "approval.decided") return "working";
    if (event.type === "agent.offline") return "offline";
    if (event.type === "error" && event.payload.retryable === false) return "error";
    if (event.type === "agent.status") {
      const status = event.payload.state;
      if (status === "idle" || status === "working" || status === "error") return status;
      if (status === "waiting") return "waiting_approval";
    }
    return currentState;
  }

  subscribeVoice(agentId: string, onEvent: (event: StoredEvent) => void): () => void {
    let set = this.voiceSubscribers.get(agentId);
    if (!set) {
      set = new Set();
      this.voiceSubscribers.set(agentId, set);
    }
    set.add(onEvent);
    return () => {
      set.delete(onEvent);
      if (set.size === 0) this.voiceSubscribers.delete(agentId);
    };
  }

  private publishVoice(event: StoredEvent): void {
    if (event.event.type !== "message.final" && event.event.type !== "approval.requested") return;
    const set = this.voiceSubscribers.get(event.event.agentId);
    if (!set) return;
    for (const cb of set) cb(event);
  }
  async recordOffline(agentId: string, reason: string): Promise<boolean> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      const result = await client.query<AgentRow>(
        "SELECT last_agent_seq, state, lane, last_seen_at FROM agents WHERE id = $1 FOR UPDATE",
        [agentId],
      );
      const agent = result.rows[0];
      const timeoutMs = reason === "mcp_timeout" ? 120_000 : reason === "heartbeat_timeout" ? 30_000 : null;
      if (
        !agent ||
        agent.state === "offline" ||
        (timeoutMs !== null && agent.last_seen_at && Date.now() - new Date(agent.last_seen_at).getTime() < timeoutMs)
      ) {
        await client.query("COMMIT");
        transactionOpen = false;
        return false;
      }

      await client.query("SELECT pg_advisory_xact_lock($1)", [1095193935]);

      const event = HubOfflineEventSchema.parse({
        schemaVersion: 1,
        eventId: randomUUID(),
        agentId,
        agentSeq: null,
        source: "hub",
        sessionId: null,
        taskId: null,
        type: "agent.offline",
        ts: new Date().toISOString(),
        payload: { reason },
      });
      const inserted = await client.query<InsertRow>(
        `INSERT INTO events (source, event_id, agent_id, agent_seq, session_id, task_id, type, ts, payload)
         VALUES ('hub', $1, $2, NULL, NULL, NULL, 'agent.offline', $3, $4) RETURNING seq, event_id`,
        [event.eventId, agentId, new Date(event.ts), JSON.stringify(event.payload)],
      );
      await client.query("UPDATE agents SET state = 'offline' WHERE id = $1", [agentId]);
      await client.query("COMMIT");
      transactionOpen = false;

      this.metrics.eventsTotal.inc({ type: event.type, lane: agent.lane });
      this.metrics.agents.dec({ state: agent.state });
      this.metrics.agents.inc({ state: "offline" });
      const row = inserted.rows[0];
      if (row) {
        this.publish({ seq: Number(row.seq), event, committedAt: Date.now() });
        this.publishVoice({ seq: Number(row.seq), event, committedAt: Date.now() });
      }
      return true;
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
      this.metrics.dbWriteErrorsTotal.inc();
      throw error;
    } finally {
      client.release();
    }
  }

  recordApprovalRequested(
    agentId: string,
    taskId: string | null,
    payload: ApprovalRequestedPayload,
  ): Promise<boolean> {
    return this.recordHubApprovalEvent(agentId, taskId, "approval.requested", payload);
  }

  recordApprovalDecided(
    agentId: string,
    taskId: string | null,
    payload: ApprovalDecidedPayload,
  ): Promise<boolean> {
    return this.recordHubApprovalEvent(agentId, taskId, "approval.decided", payload);
  }

  private async recordHubApprovalEvent(
    agentId: string,
    taskId: string | null,
    type: "approval.requested" | "approval.decided",
    payload: ApprovalRequestedPayload | ApprovalDecidedPayload,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      const agentResult = await client.query<AgentRow>(
        "SELECT last_agent_seq, state, lane FROM agents WHERE id = $1 FOR UPDATE",
        [agentId],
      );
      const agent = agentResult.rows[0];
      if (!agent) {
        await client.query("COMMIT");
        transactionOpen = false;
        return false;
      }
      await client.query("SELECT pg_advisory_xact_lock($1)", [1095193935]);
      const base = {
        schemaVersion: 1,
        eventId: randomUUID(),
        agentId,
        agentSeq: null,
        source: "hub" as const,
        sessionId: null,
        taskId,
        ts: new Date().toISOString(),
        type,
        payload,
      };
      const event = type === "approval.requested"
        ? HubApprovalRequestedEventSchema.parse(base)
        : HubApprovalDecidedEventSchema.parse(base);
      const inserted = await client.query<InsertRow>(
        `INSERT INTO events (source, event_id, agent_id, agent_seq, session_id, task_id, type, ts, payload)
         VALUES ('hub', $1, $2, NULL, NULL, $3, $4, $5, $6) RETURNING seq, event_id`,
        [event.eventId, agentId, taskId, type, new Date(event.ts), JSON.stringify(payload)],
      );
      const nextState = type === "approval.requested" ? "waiting_approval" : "working";
      await client.query("UPDATE agents SET state = $2 WHERE id = $1", [agentId, nextState]);
      await client.query("COMMIT");
      transactionOpen = false;
      if (agent.state !== nextState) {
        this.metrics.agents.dec({ state: agent.state });
        this.metrics.agents.inc({ state: nextState });
      }
      this.metrics.eventsTotal.inc({ type, lane: agent.lane });
      const row = inserted.rows[0];
      if (row) {
        this.publish({ seq: Number(row.seq), event, committedAt: Date.now() });
        this.publishVoice({ seq: Number(row.seq), event, committedAt: Date.now() });
      }
      return true;
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
      this.metrics.dbWriteErrorsTotal.inc();
      throw error;
    } finally {
      client.release();
    }
  }
}
