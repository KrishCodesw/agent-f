import type { Histogram } from "prom-client";
import type { Command, CommandResult } from "../../shared/src/schemas.js";

const COMMAND_TIMEOUT_MS = 10_000;

interface PendingCommand {
  command: Command;
  agentId: string;
  taskId: string | undefined;
  resolve: (result: CommandResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  sentAt: number;
}

export interface CommandTrackerDeps {
  sendCommand: (agentId: string, command: Command) => Promise<void>;
  commandAckSeconds: Histogram;
}

export class CommandTracker {
  private readonly pending = new Map<string, PendingCommand>();

  constructor(private readonly deps: CommandTrackerDeps) {}

  send(agentId: string, command: Command, taskId?: string): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.commandId);
        reject(
          new Error(`command ${command.commandId} timed out (no result within ${COMMAND_TIMEOUT_MS / 1000}s)`),
        );
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(command.commandId, {
        command,
        agentId,
        taskId,
        resolve,
        reject,
        timer,
        sentAt: Date.now(),
      });
      void this.deps.sendCommand(agentId, command).catch((error) => {
        this.pending.delete(command.commandId);
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  handleResult(agentId: string, commandId: string, result: CommandResult): void {
    const pending = this.pending.get(commandId);
    if (!pending) return; // duplicate result or unknown command
    if (pending.agentId !== agentId) return;
    this.pending.delete(commandId);
    clearTimeout(pending.timer);
    const duration = (Date.now() - pending.sentAt) / 1000;
    const outcome =
      result.status === "accepted" ? "accepted" : result.status === "rejected" ? "rejected" : "done";
    this.deps.commandAckSeconds.observe({ type: pending.command.type, outcome }, duration);
    pending.resolve(result);
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
