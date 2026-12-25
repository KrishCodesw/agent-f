import type { Pool } from "pg";
import type { EventMetrics } from "./event-pipeline.js";

export interface PresenceLease {
  agentId: string;
  id: symbol;
  lane: string;
}

export class PresenceTracker {
  private readonly connections = new Map<string, Set<symbol>>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly pool: Pool,
    private readonly metrics: EventMetrics,
    private readonly recordOffline: (agentId: string, reason: string) => Promise<boolean>,
    private readonly reportError: (error: unknown) => void,
  ) {}

  start(): void {
    if (this.timer) return;
    void this.sweep().catch(this.reportError);
    this.timer = setInterval(() => void this.sweep().catch(this.reportError), 10_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async connect(agentId: string): Promise<PresenceLease> {
    const result = await this.pool.query<{ lane: string; state: string }>(
      "SELECT lane, state FROM agents WHERE id = $1",
      [agentId],
    );
    const agent = result.rows[0];
    if (!agent) throw new Error("Agent not found while opening presence lease");
    const id = Symbol(agentId);
    const leases = this.connections.get(agentId) ?? new Set<symbol>();
    leases.add(id);
    this.connections.set(agentId, leases);
    // Spec 11.3: an open connection makes the agent online again, so a
    // reconnect after the hub restarted moves it from offline to idle.
    if (agent.state === "offline") {
      await this.pool.query("UPDATE agents SET state = 'idle', last_seen_at = now() WHERE id = $1", [agentId]);
      this.metrics.agents.dec({ state: "offline" });
      this.metrics.agents.inc({ state: "idle" });
    } else {
      await this.pool.query("UPDATE agents SET last_seen_at = now() WHERE id = $1", [agentId]);
    }
    return { agentId, id, lane: agent.lane };
  }

  async heartbeat(lease: PresenceLease): Promise<void> {
    if (!this.connections.get(lease.agentId)?.has(lease.id)) return;
    await this.pool.query("UPDATE agents SET last_seen_at = now() WHERE id = $1", [lease.agentId]);
  }

  async disconnect(lease: PresenceLease): Promise<void> {
    const leases = this.connections.get(lease.agentId);
    if (!leases?.delete(lease.id) || leases.size > 0) return;
    this.connections.delete(lease.agentId);
    const recorded = await this.recordOffline(lease.agentId, "connection_lost");
    if (recorded) this.metrics.agentDisconnectsTotal.inc({ lane: lease.lane });
  }

  async sweep(): Promise<void> {
    const lost = await this.pool.query<{ id: string; lane: string }>(
      `SELECT id, lane FROM agents
       WHERE state <> 'offline' AND (
         (lane IN ('A', 'B') AND last_seen_at < now() - interval '30 seconds') OR
         (lane = 'C' AND last_seen_at < now() - interval '120 seconds')
       )`,
    );
    for (const agent of lost.rows) {
      const recorded = await this.recordOffline(agent.id, agent.lane === "C" ? "mcp_timeout" : "heartbeat_timeout");
      if (recorded) {
        if (agent.lane !== "C") this.connections.delete(agent.id);
        this.metrics.agentDisconnectsTotal.inc({ lane: agent.lane });
      }
    }
    await this.pool.query(
      `UPDATE tasks AS task SET state = 'failed', finished_at = now(), summary = 'agent_lost'
       FROM agents AS agent
       WHERE task.agent_id = agent.id AND task.state = 'running'
         AND agent.state = 'offline'
         AND agent.last_seen_at < now() - interval '120 seconds'`,
    );
    await this.refreshAgentGauge();
  }

  private async refreshAgentGauge(): Promise<void> {
    const result = await this.pool.query<{ state: string; count: string }>(
      "SELECT state, count(*)::text AS count FROM agents GROUP BY state",
    );
    this.metrics.agents.reset();
    for (const row of result.rows) this.metrics.agents.set({ state: row.state }, Number(row.count));
  }
}
