import { chmod, mkdir, open, readFile, rename, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { AgentEventSchema, type AgentEvent } from "../../shared/src/schemas.js";

export type UnsequencedAgentEvent = Omit<AgentEvent, "agentSeq">;

const COMPACTION_THRESHOLD_BYTES = 10 * 1024 * 1024;

export class Sequencer {
  private events: AgentEvent[] = [];
  private nextSeq = 1;
  private acknowledgedSeq = 0;
  private acknowledgedBytes = 0;
  private file: FileHandle | undefined;
  private operation: Promise<void> = Promise.resolve();

  constructor(
    private readonly agentId: string,
    private readonly outboxPath: string,
  ) {}

  async initialize(): Promise<void> {
    if (this.file) throw new Error("Sequencer is already initialized");
    await mkdir(dirname(this.outboxPath), { recursive: true });
    this.file = await open(this.outboxPath, "a+");
    await chmod(this.outboxPath, 0o600);
    this.acknowledgedSeq = await this.readAcknowledgedSequence();

    const contents = await readFile(this.outboxPath, "utf8");
    const lastNewline = contents.lastIndexOf("\n");
    const completeContents = contents.slice(0, lastNewline + 1);
    if (completeContents.length !== contents.length) {
      await this.file.truncate(Buffer.byteLength(completeContents));
      await this.file.sync();
    }

    let lastStoredSeq = 0;
    for (const line of completeContents.split("\n")) {
      if (!line) continue;
      const event = AgentEventSchema.parse(JSON.parse(line));
      if (event.agentId !== this.agentId) throw new Error("Outbox contains an event for another agent");
      if (lastStoredSeq > 0 && event.agentSeq !== lastStoredSeq + 1) {
        throw new Error("Outbox event sequence is not contiguous");
      }
      lastStoredSeq = event.agentSeq;
      if (event.agentSeq > this.acknowledgedSeq) this.events.push(event);
    }

    this.nextSeq = Math.max(lastStoredSeq, this.acknowledgedSeq) + 1;
  }

  append(batch: readonly UnsequencedAgentEvent[]): Promise<AgentEvent[]> {
    return this.serialize(async () => {
      const file = this.requireFile();
      if (batch.length === 0) return [];

      const startSeq = this.nextSeq;
      const sequenced = batch.map((event, index) =>
        AgentEventSchema.parse({ ...event, agentSeq: startSeq + index }),
      );
      if (sequenced.some((event) => event.agentId !== this.agentId)) {
        throw new Error("Event agentId does not match this sequencer");
      }
      for (const event of sequenced) {
        if (Buffer.byteLength(JSON.stringify(event.payload), "utf8") > 64 * 1024) {
          throw new Error("Event payload exceeds 64 KB");
        }
      }

      const originalSize = (await file.stat()).size;
      try {
        await file.writeFile(sequenced.map((event) => `${JSON.stringify(event)}\n`).join(""));
        await file.sync();
      } catch (error) {
        await file.truncate(originalSize);
        await file.sync();
        throw error;
      }
      this.nextSeq += sequenced.length;
      this.events.push(...sequenced);
      return sequenced;
    });
  }

  eventsFrom(agentSeq: number, limit = 100): AgentEvent[] {
    return this.events.filter((event) => event.agentSeq >= agentSeq).slice(0, limit);
  }

  get lastAckedAgentSeq(): number {
    return this.acknowledgedSeq;
  }

  acknowledge(upToAgentSeq: number): Promise<void> {
    return this.serialize(async () => {
      this.requireFile();
      const lastSeq = this.nextSeq - 1;
      if (!Number.isInteger(upToAgentSeq) || upToAgentSeq < 0 || upToAgentSeq > lastSeq) {
        throw new Error("Acknowledgement is outside the sequenced event range");
      }
      if (upToAgentSeq <= this.acknowledgedSeq) return;

      await this.persistAcknowledgedSequence(upToAgentSeq);
      const acknowledged = this.events.filter((event) => event.agentSeq <= upToAgentSeq);
      this.acknowledgedBytes += acknowledged.reduce(
        (total, event) => total + Buffer.byteLength(`${JSON.stringify(event)}\n`),
        0,
      );
      this.events = this.events.filter((event) => event.agentSeq > upToAgentSeq);
      this.acknowledgedSeq = upToAgentSeq;

      if (this.acknowledgedBytes > COMPACTION_THRESHOLD_BYTES) await this.compact();
    });
  }

  async close(): Promise<void> {
    await this.operation;
    await this.file?.close();
    this.file = undefined;
  }

  private requireFile(): FileHandle {
    if (!this.file) throw new Error("Sequencer is not initialized");
    return this.file;
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.operation.then(work);
    this.operation = result.then(() => undefined, () => undefined);
    return result;
  }

  private async readAcknowledgedSequence(): Promise<number> {
    try {
      const value = Number((await readFile(`${this.outboxPath}.ack`, "utf8")).trim());
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid outbox acknowledgement checkpoint");
      return value;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
      throw error;
    }
  }

  private async persistAcknowledgedSequence(agentSeq: number): Promise<void> {
    const ackPath = `${this.outboxPath}.ack`;
    const temporaryPath = `${ackPath}.tmp`;
    const temporaryFile = await open(temporaryPath, "w", 0o600);
    try {
      await temporaryFile.writeFile(`${agentSeq}\n`);
      await temporaryFile.sync();
    } finally {
      await temporaryFile.close();
    }
    await rename(temporaryPath, ackPath);
    await chmod(ackPath, 0o600);
  }

  private async compact(): Promise<void> {
    const temporaryPath = `${this.outboxPath}.tmp`;
    const temporaryFile = await open(temporaryPath, "w", 0o600);
    try {
      await temporaryFile.writeFile(this.events.map((event) => `${JSON.stringify(event)}\n`).join(""));
      await temporaryFile.sync();
    } finally {
      await temporaryFile.close();
    }

    await this.requireFile().close();
    this.file = undefined;
    try {
      await rename(temporaryPath, this.outboxPath);
    } finally {
      this.file = await open(this.outboxPath, "a+");
    }
    await chmod(this.outboxPath, 0o600);
    this.acknowledgedBytes = 0;
  }
}