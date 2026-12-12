import { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  AgentEventSchema,
  HubOfflineEventSchema,
  AgentOnlinePayloadSchema,
  AgentOfflinePayloadSchema,
  AgentStatusPayloadSchema,
  TaskStartedPayloadSchema,
  MessageChunkPayloadSchema,
  MessageFinalPayloadSchema,
  ToolCallPayloadSchema,
  ToolResultPayloadSchema,
  ApprovalRequestedPayloadSchema,
  ApprovalDecidedPayloadSchema,
  TaskFinishedPayloadSchema,
  ErrorPayloadSchema,
  CommandSchema,
  CommandResultSchema,
  ProblemJsonSchema,
  DashboardFrameSchema,
  ConnectorFrameSchema,
} from "../src/schemas.js";
import { fixtures } from "../src/fixtures.js";

function roundTrip(schema: unknown, valid: unknown, invalid: unknown) {
  const s = schema as typeof AgentEventSchema;
  expect(() => s.parse(valid)).not.toThrow();
  expect(() => s.parse(invalid)).toThrow();
}

describe("contract fixtures", () => {
  it("7.1 event envelope", () => {
    roundTrip(
      AgentEventSchema,
      fixtures.agentEvent.valid,
      fixtures.agentEvent.invalid,
    );
  });

  it("7.1 hub-generated offline event", () => {
    roundTrip(
      HubOfflineEventSchema,
      fixtures.hubOfflineEvent.valid,
      fixtures.hubOfflineEvent.invalid,
    );
  });

  it("7.2 agent.online payload", () => {
    roundTrip(
      AgentOnlinePayloadSchema,
      fixtures.agentOnlinePayload.valid,
      fixtures.agentOnlinePayload.invalid,
    );
  });

  it("7.2 agent.offline payload", () => {
    roundTrip(
      AgentOfflinePayloadSchema,
      fixtures.agentOfflinePayload.valid,
      fixtures.agentOfflinePayload.invalid,
    );
  });

  it("7.2 agent.status payload", () => {
    roundTrip(
      AgentStatusPayloadSchema,
      fixtures.agentStatusPayload.valid,
      fixtures.agentStatusPayload.invalid,
    );
  });

  it("7.2 task.started payload", () => {
    roundTrip(
      TaskStartedPayloadSchema,
      fixtures.taskStartedPayload.valid,
      fixtures.taskStartedPayload.invalid,
    );
  });

  it("7.2 message.chunk payload", () => {
    roundTrip(
      MessageChunkPayloadSchema,
      fixtures.messageChunkPayload.valid,
      fixtures.messageChunkPayload.invalid,
    );
  });

  it("7.2 message.final payload", () => {
    roundTrip(
      MessageFinalPayloadSchema,
      fixtures.messageFinalPayload.valid,
      fixtures.messageFinalPayload.invalid,
    );
  });

  it("7.2 tool.call payload", () => {
    roundTrip(
      ToolCallPayloadSchema,
      fixtures.toolCallPayload.valid,
      fixtures.toolCallPayload.invalid,
    );
  });

  it("7.2 tool.result payload", () => {
    roundTrip(
      ToolResultPayloadSchema,
      fixtures.toolResultPayload.valid,
      fixtures.toolResultPayload.invalid,
    );
  });

  it("7.2 approval.requested payload", () => {
    roundTrip(
      ApprovalRequestedPayloadSchema,
      fixtures.approvalRequestedPayload.valid,
      fixtures.approvalRequestedPayload.invalid,
    );
  });

  it("7.2 approval.decided payload", () => {
    roundTrip(
      ApprovalDecidedPayloadSchema,
      fixtures.approvalDecidedPayload.valid,
      fixtures.approvalDecidedPayload.invalid,
    );
  });

  it("7.2 task.finished payload", () => {
    roundTrip(
      TaskFinishedPayloadSchema,
      fixtures.taskFinishedPayload.valid,
      fixtures.taskFinishedPayload.invalid,
    );
  });

  it("7.2 error payload", () => {
    roundTrip(
      ErrorPayloadSchema,
      fixtures.errorPayload.valid,
      fixtures.errorPayload.invalid,
    );
  });

  it("8 command", () => {
    roundTrip(
      CommandSchema,
      fixtures.command.valid,
      fixtures.command.invalid,
    );
  });

  it("8 command result", () => {
    roundTrip(
      CommandResultSchema,
      fixtures.commandResult.valid,
      fixtures.commandResult.invalid,
    );
  });

  it("9.1 problem+json", () => {
    roundTrip(
      ProblemJsonSchema,
      fixtures.problemJson.valid,
      fixtures.problemJson.invalid,
    );
  });

  it("9.2 dashboard frames", () => {
    const s: z.ZodTypeAny = DashboardFrameSchema;
    expect(() => s.parse(fixtures.dashboardHello.valid)).not.toThrow();
    expect(() => s.parse(fixtures.dashboardHello.invalid)).toThrow();
    expect(() => s.parse(fixtures.dashboardWelcome.valid)).not.toThrow();
    expect(() => s.parse(fixtures.dashboardWelcome.invalid)).toThrow();
    expect(() => s.parse(fixtures.dashboardEvent.valid)).not.toThrow();
    expect(() => s.parse(fixtures.dashboardEvent.invalid)).toThrow();
    expect(() => s.parse(fixtures.dashboardHubOfflineEvent.valid)).not.toThrow();
    expect(() => s.parse(fixtures.dashboardHubOfflineEvent.invalid)).toThrow();
    expect(() => s.parse(fixtures.dashboardResync.valid)).not.toThrow();
    expect(() => s.parse(fixtures.dashboardResync.invalid)).toThrow();
    expect(() => s.parse(fixtures.dashboardPing.valid)).not.toThrow();
    expect(() => s.parse(fixtures.dashboardPing.invalid)).toThrow();
    expect(() => s.parse(fixtures.dashboardPong.valid)).not.toThrow();
    expect(() => s.parse(fixtures.dashboardPong.invalid)).toThrow();
  });

  it("9.3 connector frames", () => {
    const s: z.ZodTypeAny = ConnectorFrameSchema;
    expect(() => s.parse(fixtures.connectorHello.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorHello.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorReady.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorReady.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorEvents.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorEvents.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorAck.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorAck.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorCommand.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorCommand.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorResult.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorResult.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorReject.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorReject.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorPing.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorPing.invalid)).toThrow();
    expect(() => s.parse(fixtures.connectorPong.valid)).not.toThrow();
    expect(() => s.parse(fixtures.connectorPong.invalid)).toThrow();
  });
});
