import { z } from "zod";

/* ========================================================================
   7 Event contract (spec section 7)
   ======================================================================== */

// --- 7.1 Envelope ---
export const AgentEventSchema = z.object({
  schemaVersion: z.literal(1),
  eventId: z.string().uuid(),
  agentId: z.string().uuid(),
  agentSeq: z.number().int().nonnegative(),
  sessionId: z.string().nullable(),
  taskId: z.string().nullable(),
  type: z.string(),
  ts: z.string().datetime(),
  payload: z.record(z.string(), z.unknown()),
});

export type AgentEvent = z.infer<typeof AgentEventSchema>;

// --- 7.2 Event type payloads ---
export const AgentOnlinePayloadSchema = z.object({
  version: z.string(),
  capabilities: z.array(z.string()),
});
export type AgentOnlinePayload = z.infer<typeof AgentOnlinePayloadSchema>;

export const AgentOfflinePayloadSchema = z.object({
  reason: z.string(),
});
export type AgentOfflinePayload = z.infer<typeof AgentOfflinePayloadSchema>;

export const HubOfflineEventSchema = z.object({
  schemaVersion: z.literal(1),
  eventId: z.string().uuid(),
  agentId: z.string().uuid(),
  agentSeq: z.null(),
  source: z.literal("hub"),
  sessionId: z.string().nullable(),
  taskId: z.string().nullable(),
  type: z.literal("agent.offline"),
  ts: z.string().datetime(),
  payload: AgentOfflinePayloadSchema,
});

export type HubOfflineEvent = z.infer<typeof HubOfflineEventSchema>;

const HubApprovalEnvelope = z.object({
  schemaVersion: z.literal(1),
  eventId: z.string().uuid(),
  agentId: z.string().uuid(),
  agentSeq: z.null(),
  source: z.literal("hub"),
  sessionId: z.string().nullable(),
  taskId: z.string().uuid().nullable(),
  ts: z.string().datetime(),
});

export const AgentStatusPayloadSchema = z.object({
  state: z.string(),
  detail: z.string().max(500),
});
export type AgentStatusPayload = z.infer<typeof AgentStatusPayloadSchema>;

export const TaskStartedPayloadSchema = z.object({
  prompt: z.string(),
});
export type TaskStartedPayload = z.infer<typeof TaskStartedPayloadSchema>;

export const MessageChunkPayloadSchema = z.object({
  role: z.literal("assistant"),
  text: z.string(),
});
export type MessageChunkPayload = z.infer<typeof MessageChunkPayloadSchema>;

export const MessageFinalPayloadSchema = z.object({
  role: z.union([z.literal("assistant"), z.literal("operator")]),
  text: z.string(),
  truncated: z.boolean(),
});
export type MessageFinalPayload = z.infer<typeof MessageFinalPayloadSchema>;

export const ToolCallPayloadSchema = z.object({
  callId: z.string(),
  name: z.string(),
  input: z.unknown(),
  truncated: z.boolean(),
});
export type ToolCallPayload = z.infer<typeof ToolCallPayloadSchema>;

export const ToolResultPayloadSchema = z.object({
  callId: z.string(),
  ok: z.boolean(),
  outputPreview: z.unknown(),
  truncated: z.boolean(),
});
export type ToolResultPayload = z.infer<typeof ToolResultPayloadSchema>;

export const ApprovalRequestedPayloadSchema = z.object({
  approvalId: z.string().uuid(),
  tool: z.string(),
  input: z.unknown(),
  reason: z.string(),
  expiresAt: z.string().datetime(),
});
export type ApprovalRequestedPayload = z.infer<typeof ApprovalRequestedPayloadSchema>;

export const ApprovalDecidedPayloadSchema = z.object({
  approvalId: z.string().uuid(),
  decision: z.enum(["approved", "denied"]),
  decidedBy: z.string().uuid().nullable(),
});
export type ApprovalDecidedPayload = z.infer<typeof ApprovalDecidedPayloadSchema>;

export const HubApprovalRequestedEventSchema = HubApprovalEnvelope.extend({
  type: z.literal("approval.requested"),
  payload: ApprovalRequestedPayloadSchema,
});
export const HubApprovalDecidedEventSchema = HubApprovalEnvelope.extend({
  type: z.literal("approval.decided"),
  payload: ApprovalDecidedPayloadSchema,
});
export const HubEventSchema = z.union([
  HubOfflineEventSchema,
  HubApprovalRequestedEventSchema,
  HubApprovalDecidedEventSchema,
]);
export type HubApprovalRequestedEvent = z.infer<typeof HubApprovalRequestedEventSchema>;
export type HubApprovalDecidedEvent = z.infer<typeof HubApprovalDecidedEventSchema>;
export type HubEvent = AgentEvent | z.infer<typeof HubEventSchema>;

export const TaskFinishedPayloadSchema = z.object({
  outcome: z.enum(["succeeded", "failed", "cancelled"]),
  summary: z.string(),
  costUsd: z.number().nonnegative(),
  durationMs: z.number().int().nonnegative(),
});
export type TaskFinishedPayload = z.infer<typeof TaskFinishedPayloadSchema>;

/* ========================================================================
   9.4 MCP tool inputs
   ======================================================================== */

export const McpReportStatusInputSchema = z.object({
  state: z.enum(["idle", "working", "waiting", "error"]),
  detail: z.string().max(500),
});
export const McpBearerTokenSchema = z.string().regex(/^ahm_[A-Za-z0-9_-]{43}$/);
export const McpSessionIdSchema = z.string().uuid();
export const McpReportProgressInputSchema = z.object({
  taskId: z.string().uuid(),
  text: z.string(),
});
export const McpGetNextTaskInputSchema = z.object({});
export const McpCompleteTaskInputSchema = z.object({
  taskId: z.string().uuid(),
  outcome: z.enum(["succeeded", "failed", "cancelled"]),
  summary: z.string(),
});
export const McpSendMessageInputSchema = z.object({ text: z.string().min(1) });
export const McpRequestApprovalInputSchema = z.object({
  tool: z.string().min(1),
  input: z.unknown().refine((value) => value !== undefined),
  reason: z.string().min(1),
});

export const ErrorPayloadSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
});
export type ErrorPayload = z.infer<typeof ErrorPayloadSchema>;

/* ========================================================================
   8 Command contract (spec section 8)
   ======================================================================== */

export const CommandSchema = z.object({
  schemaVersion: z.literal(1),
  commandId: z.string().uuid(),
  agentId: z.string().uuid(),
  type: z.enum([
    "start_task",
    "send_message",
    "interrupt",
    "stop_session",
    "approval_decision",
  ]),
  issuedAt: z.string().datetime(),
  issuedBy: z.string(),
  payload: z.record(z.string(), z.unknown()),
});

export type Command = z.infer<typeof CommandSchema>;

export const CommandResultSchema = z.object({
  commandId: z.string().uuid(),
  status: z.enum(["accepted", "rejected", "done"]),
  detail: z.string().optional(),
});

export type CommandResult = z.infer<typeof CommandResultSchema>;

/* ========================================================================
   9.1 REST errors (problem+json, RFC 7807)
   ======================================================================== */

export const ProblemJsonSchema = z.object({
  type: z.string().optional(),
  title: z.string(),
  status: z.number().int().nonnegative().max(599),
  detail: z.string().optional(),
  instance: z.string().optional(),
});

export type ProblemJson = z.infer<typeof ProblemJsonSchema>;

/* ========================================================================
   9.2 Dashboard WebSocket frames (spec section 9.2)
   ======================================================================== */

export const DashboardHelloSchema = z.object({
  t: z.literal("hello"),
  lastSeq: z.number().int().nonnegative(),
});

export const DashboardWelcomeSchema = z.object({
  t: z.literal("welcome"),
  headSeq: z.number().int().nonnegative(),
  serverTime: z.string().datetime(),
});

export const DashboardEventSchema = z.object({
  t: z.literal("event"),
  seq: z.number().int().nonnegative(),
  event: z.union([AgentEventSchema, HubEventSchema]),
});

export const DashboardResyncSchema = z.object({
  t: z.literal("resync"),
  reason: z.string(),
});

export const DashboardPingSchema = z.object({ t: z.literal("ping") });
export const DashboardPongSchema = z.object({ t: z.literal("pong") });

export const DashboardAlertSchema = z.object({
  t: z.literal("alert"),
  alerts: z.array(
    z.object({
      alertId: z.string(),
      alertname: z.string(),
      severity: z.string(),
      status: z.enum(["firing", "resolved"]),
      summary: z.string(),
      startedAt: z.string().datetime(),
      resolvedAt: z.string().datetime().nullable(),
    }),
  ),
});

export const DashboardFrameSchema = z.discriminatedUnion("t", [
  DashboardHelloSchema,
  DashboardWelcomeSchema,
  DashboardEventSchema,
  DashboardResyncSchema,
  DashboardAlertSchema,
  DashboardPingSchema,
  DashboardPongSchema,
]);

export type DashboardFrame = z.infer<typeof DashboardFrameSchema>;

/* ========================================================================
   9.3 Connector WebSocket frames (spec section 9.3)
   ======================================================================== */

export const ConnectorHelloSchema = z.object({
  t: z.literal("hello"),
  connectorVersion: z.string(),
  kind: z.string(),
  capabilities: z.array(z.string()),
  lastAckedAgentSeq: z.number().int().nonnegative(),
});

export const ConnectorReadySchema = z.object({
  t: z.literal("ready"),
  expectedAgentSeq: z.number().int().nonnegative(),
  heartbeatSec: z.number().int().nonnegative(),
});

export const ConnectorEventsSchema = z.object({
  t: z.literal("events"),
  events: z.array(AgentEventSchema).min(1).max(100),
});

export const ConnectorAckSchema = z.object({
  t: z.literal("ack"),
  upToAgentSeq: z.number().int().nonnegative(),
});

export const ConnectorCommandSchema = z.object({
  t: z.literal("command"),
  command: CommandSchema,
});

export const ConnectorApprovalRequestSchema = z.object({
  t: z.literal("approval_request"),
  request: ApprovalRequestedPayloadSchema.extend({ taskId: z.string().uuid().nullable() }),
});

export const ConnectorPoliciesSchema = z.object({
  t: z.literal("policies"),
  policies: z.array(z.object({
    agentId: z.string().uuid().nullable(),
    toolPattern: z.string().min(1).max(255),
    decision: z.enum(["allow", "ask", "deny"]),
    priority: z.number().int().min(0).max(10_000),
  })).max(1_000),
});

export const ConnectorResultSchema = z.object({
  t: z.literal("result"),
  result: CommandResultSchema,
});

export const ConnectorRejectSchema = z.object({
  t: z.literal("reject"),
  code: z.string(),
  expectedAgentSeq: z.number().int().nonnegative(),
});

export const ConnectorPingSchema = z.object({ t: z.literal("ping") });
export const ConnectorPongSchema = z.object({ t: z.literal("pong") });

export const ConnectorFrameSchema = z.discriminatedUnion("t", [
  ConnectorHelloSchema,
  ConnectorReadySchema,
  ConnectorEventsSchema,
  ConnectorAckSchema,
  ConnectorCommandSchema,
  ConnectorApprovalRequestSchema,
  ConnectorPoliciesSchema,
  ConnectorResultSchema,
  ConnectorRejectSchema,
  ConnectorPingSchema,
  ConnectorPongSchema,
]);

export type ConnectorFrame = z.infer<typeof ConnectorFrameSchema>;
