import {
  AgentEventSchema,
  CommandSchema,
  CommandResultSchema,
  ProblemJsonSchema,
  DashboardFrameSchema,
  ConnectorFrameSchema,
} from "./schemas.js";

// Each schema has a `valid` fixture (JSON that parses and validates) and an
// `invalid` fixture (JSON that must fail validation). Keys mirror spec sections.
// All UUIDs in valid fixtures are valid UUID v4 (version nibble 4, variant a/b).

const EID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const AID = "f47ac10b-58cc-4372-a567-0e02b2c3d480";
const OID = "f47ac10b-58cc-4372-a567-0e02b2c3d481";
const CID = "f47ac10b-58cc-4372-a567-0e02b2c3d482";
const TID = "f47ac10b-58cc-4372-a567-0e02b2c3d483";

export const fixtures = {
  // 7.1 Event envelope
  agentEvent: {
    valid: {
      schemaVersion: 1,
      eventId: EID,
      agentId: AID,
      agentSeq: 1,
      sessionId: null,
      taskId: null,
      type: "agent.online",
      ts: "2026-12-11T10:00:00.000Z",
      payload: { version: "2.4.4", capabilities: ["filesystem"] },
    },
    invalid: {
      schemaVersion: 2,
      eventId: "not-a-uuid",
      agentId: "also-not-a-uuid",
      agentSeq: -1,
      sessionId: null,
      taskId: null,
      type: "agent.online",
      ts: "not-a-date",
      payload: { version: "2.4.4" },
    },
  },
  hubOfflineEvent: {
    valid: {
      schemaVersion: 1,
      eventId: EID,
      agentId: AID,
      agentSeq: null,
      source: "hub",
      sessionId: null,
      taskId: null,
      type: "agent.offline",
      ts: "2026-12-11T10:00:00.000Z",
      payload: { reason: "connection_lost" },
    },
    invalid: {
      schemaVersion: 1,
      eventId: EID,
      agentId: AID,
      agentSeq: 0,
      source: "hub",
      sessionId: null,
      taskId: null,
      type: "agent.offline",
      ts: "2026-12-11T10:00:00.000Z",
      payload: { reason: "connection_lost" },
    },
  },
  // 7.2 payloads
  agentOnlinePayload: {
    valid: { version: "2.4.4", capabilities: ["filesystem", "shell"] },
    invalid: { version: 2, capabilities: "filesystem" },
  },
  agentOfflinePayload: {
    valid: { reason: "shutdown" },
    invalid: { reason: 123 },
  },
  agentStatusPayload: {
    valid: { state: "idle", detail: "ready" },
    invalid: { state: "idle", detail: "x".repeat(501) },
  },
  taskStartedPayload: {
    valid: { prompt: "hello" },
    invalid: { prompt: 123 },
  },
  messageChunkPayload: {
    valid: { role: "assistant", text: "hi" },
    invalid: { role: "user", text: "hi" },
  },
  messageFinalPayload: {
    valid: { role: "operator", text: "done", truncated: false },
    invalid: { role: "bot", text: "done", truncated: false },
  },
  toolCallPayload: {
    valid: { callId: "call_1", name: "Read", input: { path: "/" }, truncated: false },
    invalid: { callId: 1, name: "Read", input: {}, truncated: false },
  },
  toolResultPayload: {
    valid: { callId: "call_1", ok: true, outputPreview: "ok", truncated: false },
    invalid: { callId: "call_1", ok: "yes", outputPreview: {}, truncated: false },
  },
  approvalRequestedPayload: {
    valid: {
      approvalId: OID,
      tool: "Bash",
      input: { command: "ls" },
      reason: "needs approval",
      expiresAt: "2026-12-11T11:00:00.000Z",
    },
    invalid: {
      approvalId: "not-a-uuid",
      tool: "Bash",
      input: { command: "ls" },
      reason: "needs approval",
      expiresAt: "not-a-date",
    },
  },
  approvalDecidedPayload: {
    valid: {
      approvalId: OID,
      decision: "approved",
      decidedBy: CID,
    },
    invalid: {
      approvalId: "not-a-uuid",
      decision: "maybe",
      decidedBy: "not-a-uuid",
    },
  },
  taskFinishedPayload: {
    valid: { outcome: "succeeded", summary: "done", costUsd: 0.01, durationMs: 100 },
    invalid: { outcome: "unknown", summary: "done", costUsd: -1, durationMs: -1 },
  },
  errorPayload: {
    valid: { code: "gap", message: "expected seq 5", retryable: true },
    invalid: { code: 1, message: "x", retryable: "yes" },
  },

  // 8 Command contract
  command: {
    valid: {
      schemaVersion: 1,
      commandId: CID,
      agentId: AID,
      type: "start_task",
      issuedAt: "2026-12-11T10:00:00.000Z",
      issuedBy: "operator-1",
      payload: { taskId: TID, prompt: "hi" },
    },
    invalid: {
      schemaVersion: 2,
      commandId: "not-a-uuid",
      agentId: "not-a-uuid",
      type: "bogus",
      issuedAt: "not-a-date",
      issuedBy: "operator-1",
      payload: { taskId: TID, prompt: "hi" },
    },
  },
  commandResult: {
    valid: { commandId: CID, status: "accepted", detail: "ok" },
    invalid: { commandId: "not-a-uuid", status: "bogus", detail: 123 },
  },

  // 9.1 problem+json
  problemJson: {
    valid: { type: "about:blank", title: "Unauthorized", status: 401 },
    invalid: { title: "x", status: 600 },
  },

  // 9.2 dashboard frames
  dashboardHello: {
    valid: { t: "hello", lastSeq: 0 },
    invalid: { t: "hello", lastSeq: -1 },
  },
  dashboardWelcome: {
    valid: { t: "welcome", headSeq: 5, serverTime: "2026-12-11T10:00:00.000Z" },
    invalid: { t: "welcome", headSeq: -1, serverTime: "bad" },
  },
  dashboardEvent: {
    valid: {
      t: "event",
      seq: 1,
      event: {
        schemaVersion: 1,
        eventId: EID,
        agentId: AID,
        agentSeq: 1,
        sessionId: null,
        taskId: null,
        type: "agent.online",
        ts: "2026-12-11T10:00:00.000Z",
        payload: { version: "2.4.4", capabilities: ["filesystem"] },
      },
    },
    invalid: {
      t: "event",
      seq: -1,
      event: {
        schemaVersion: 2,
        eventId: "not-a-uuid",
        agentId: "also-not-a-uuid",
        agentSeq: -1,
        sessionId: null,
        taskId: null,
        type: "agent.online",
        ts: "not-a-date",
        payload: { version: "2.4.4" },
      },
    },
  },
  dashboardHubOfflineEvent: {
    valid: {
      t: "event",
      seq: 2,
      event: {
        schemaVersion: 1,
        eventId: EID,
        agentId: AID,
        agentSeq: null,
        source: "hub",
        sessionId: null,
        taskId: null,
        type: "agent.offline",
        ts: "2026-12-11T10:00:00.000Z",
        payload: { reason: "connection_lost" },
      },
    },
    invalid: {
      t: "event",
      seq: -1,
      event: {
        schemaVersion: 1,
        eventId: EID,
        agentId: AID,
        agentSeq: null,
        source: "hub",
        sessionId: null,
        taskId: null,
        type: "agent.offline",
        ts: "2026-12-11T10:00:00.000Z",
        payload: { reason: "connection_lost" },
      },
    },
  },
  dashboardResync: {
    valid: { t: "resync", reason: "gap too large" },
    invalid: { t: "resync", reason: 123 },
  },
  dashboardPing: {
    valid: { t: "ping" },
    invalid: { t: "bogus" },
  },
  dashboardPong: {
    valid: { t: "pong" },
    invalid: { t: "bogus" },
  },

  // 9.3 connector frames
  connectorHello: {
    valid: {
      t: "hello",
      connectorVersion: "1.0.0",
      kind: "claude_code",
      capabilities: ["filesystem"],
      lastAckedAgentSeq: 0,
    },
    invalid: {
      t: "hello",
      connectorVersion: 1,
      kind: "claude_code",
      capabilities: "filesystem",
      lastAckedAgentSeq: -1,
    },
  },
  connectorReady: {
    valid: { t: "ready", expectedAgentSeq: 1, heartbeatSec: 10 },
    invalid: { t: "ready", expectedAgentSeq: -1, heartbeatSec: 10 },
  },
  connectorEvents: {
    valid: {
      t: "events",
      events: [
        {
          schemaVersion: 1,
          eventId: EID,
          agentId: AID,
          agentSeq: 1,
          sessionId: null,
          taskId: null,
          type: "agent.online",
          ts: "2026-12-11T10:00:00.000Z",
          payload: { version: "2.4.4", capabilities: ["filesystem"] },
        },
      ],
    },
    invalid: {
      t: "events",
      events: [
        {
          schemaVersion: 2,
          eventId: "not-a-uuid",
          agentId: "also-not-a-uuid",
          agentSeq: -1,
          sessionId: null,
          taskId: null,
          type: "agent.online",
          ts: "not-a-date",
          payload: { version: "2.4.4" },
        },
      ],
    },
  },
  connectorAck: {
    valid: { t: "ack", upToAgentSeq: 3 },
    invalid: { t: "ack", upToAgentSeq: -1 },
  },
  connectorCommand: {
    valid: {
      t: "command",
      command: {
        schemaVersion: 1,
        commandId: CID,
        agentId: AID,
        type: "start_task",
        issuedAt: "2026-12-11T10:00:00.000Z",
        issuedBy: "operator-1",
        payload: { taskId: TID, prompt: "hi" },
      },
    },
    invalid: {
      t: "command",
      command: {
        schemaVersion: 2,
        commandId: "not-a-uuid",
        agentId: "not-a-uuid",
        type: "bogus",
        issuedAt: "not-a-date",
        issuedBy: "operator-1",
        payload: { taskId: TID, prompt: "hi" },
      },
    },
  },
  connectorResult: {
    valid: { t: "result", result: { commandId: CID, status: "accepted", detail: "ok" } },
    invalid: { t: "result", result: { commandId: "not-a-uuid", status: "bogus", detail: 123 } },
  },
  connectorReject: {
    valid: { t: "reject", code: "gap", expectedAgentSeq: 5 },
    invalid: { t: "reject", code: 1, expectedAgentSeq: -1 },
  },
  connectorPing: {
    valid: { t: "ping" },
    invalid: { t: "bogus" },
  },
  connectorPong: {
    valid: { t: "pong" },
    invalid: { t: "bogus" },
  },
} as const;

// Re-export schemas used by the test file for clarity.
export {
  AgentEventSchema,
  CommandSchema,
  CommandResultSchema,
  ProblemJsonSchema,
  DashboardFrameSchema,
  ConnectorFrameSchema,
};
