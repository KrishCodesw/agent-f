# M2 Event pipeline

Read: scripts/spec 7.3 ; 9.2 ; 9.3 ; 10.1 ; 10.4 ; 11.1 ; 11.2 ; 11.3 ; 11.6 ; 15.2 ; 11.7

Build:
1. packages/connector core only (no adapters): ConnectorClient (WSS, back-off 1, 2, 4, 8, 16, 30 s with 20 percent jitter),
   Sequencer with an fsync outbox (JSONL), and the AgentAdapter interface in packages/shared (10.1).
2. Hub connector gateway /v1/connector: bearer auth against credentials, hello and ready, event batches, gap and duplicate handling,
   ack only after commit, heartbeat 10 s and close after 3 misses, rate limits from 11.6.
3. Event pipeline (11.1): one write queue per agent, batched insert (20 ms or 100 rows), agent state changes (11.2),
   presence sweep (11.3), the agent_lost rule for running tasks.
4. Dashboard WebSocket /v1/ws: hello with lastSeq, replay up to 10,000, resync, per-socket queue of 5,000 with close code 4000.
5. Metrics from 15.2 for these paths. Event retention job (11.7).
6. load/emit.ts: a real connector client that replays fixtures at a chosen rate.

Acceptance (automated tests or scripts, short output):
- Send duplicates and a gap: each event is in the database once and in order; the gap is rejected and then repaired.
- Kill the hub in the middle of a batch and restart it: the connector resends from its outbox; zero loss, zero duplicates.
- A dashboard client reconnects with lastSeq: no gap. With a stale lastSeq: it receives resync.
- Load: 20 producers x 8 events/s for 5 minutes (30 minutes is a release check): zero loss and p95 agenthub_event_fanout_seconds <= 0.5.
- scripts/verify PASS.
