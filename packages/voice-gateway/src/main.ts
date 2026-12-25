import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";
import { AccessToken, type VideoGrant } from "livekit-server-sdk";
import {
  Room,
  AudioSource,
  LocalAudioTrack,
  AudioStream,
  AudioFrame,
  TrackKind,
} from "@livekit/rtc-node";
import WebSocket from "ws";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { z } from "zod";

const configSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8090),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9101),
  HUB_URL: z.string().url().default("http://127.0.0.1:8080"),
  LIVEKIT_URL: z.string().url().default("ws://127.0.0.1:7880"),
  LIVEKIT_API_KEY: z.string().min(1),
  LIVEKIT_API_SECRET: z.string().min(1),
  INTERNAL_TOKEN: z.string().min(1),
  STT_URL: z.string().url().default("http://127.0.0.1:8001"),
  TTS_URL: z.string().url().default("http://127.0.0.1:8002"),
});

type Config = z.infer<typeof configSchema>;

// Spec 13.2 step 8 / 13.3 rule 2: voice settings.
const ENERGY_THRESHOLD_DBFS = -45;
const END_OF_SPEECH_MS = 700;
const MIN_UTTERANCE_MS = 300;
const MAX_UTTERANCE_MS = 30_000;
const FRAME_MS = 20;
const SAMPLE_RATE = 16_000;
const CHANNELS = 1;
const SAMPLES_PER_FRAME = (SAMPLE_RATE * FRAME_MS) / 1000;
const CALL_SILENCE_MS = 5 * 60 * 1000;
const SERVICE_TIMEOUT_MS = 5_000;

const registry = new Registry();
collectDefaultMetrics({ register: registry });
const voiceTurnSeconds = new Histogram({
  name: "agenthub_voice_turn_seconds",
  help: "End of utterance to start of spoken acknowledgement, seconds.",
  registers: [registry],
  buckets: [0.2, 0.5, 1, 2, 2.5, 3, 5],
});
const voiceUnavailableTotal = new Counter({
  name: "agenthub_voice_unavailable_total",
  help: "Voice turns failed because stt or tts did not answer.",
  registers: [registry],
});

function energyDbfs(samples: Int16Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples.length) / 32768;
  if (!Number.isFinite(rms) || rms <= 0) return -Infinity;
  return 20 * Math.log10(rms);
}

function concatInt16(parts: Int16Array[]): Int16Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function pcmToWav(samples: Int16Array, sampleRate: number, channels: number): Uint8Array {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = new Uint8Array(44);
  const headerView = new DataView(header.buffer);
  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) header[offset + i] = str.charCodeAt(i);
  };
  writeString(0, "RIFF");
  headerView.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  headerView.setUint32(16, 16, true);
  headerView.setUint16(20, 1, true);
  headerView.setUint16(22, channels, true);
  headerView.setUint32(24, sampleRate, true);
  headerView.setUint32(28, byteRate, true);
  headerView.setUint16(32, blockAlign, true);
  headerView.setUint16(34, 16, true);
  writeString(36, "data");
  headerView.setUint32(40, samples.length * 2, true);
  const out = new Uint8Array(header.length + samples.length * 2);
  out.set(header);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    outView.setInt16(44 + i * 2, samples[i] ?? 0, true);
  }
  return out;
}

export function wavToPcm(wav: Uint8Array): { data: Int16Array; sampleRate: number; channels: number } {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let dataOffset = -1;
  let dataSize = 0;
  let sampleRate = SAMPLE_RATE;
  let channels = CHANNELS;
  let i = 12;
  while (i + 8 <= wav.length) {
    const id = String.fromCharCode(...wav.slice(i, i + 4));
    const size = view.getUint32(i + 4, true);
    if (id === "fmt ") {
      sampleRate = view.getUint32(i + 12, true);
      channels = view.getUint16(i + 10, true);
    } else if (id === "data") {
      dataOffset = i + 8;
      dataSize = size;
    }
    i += 8 + ((size + 1) & ~1);
  }
  if (dataOffset < 0) throw new Error("WAV has no data chunk");
  const samples = new Int16Array(dataSize / 2);
  for (let s = 0; s < samples.length; s++) samples[s] = view.getInt16(dataOffset + s * 2, true);
  return { data: samples, sampleRate, channels };
}

// Linear resample to 16 kHz mono so each captured frame has the real duration.
export function toMono16k(wav: { data: Int16Array; sampleRate: number; channels: number }): Int16Array {
  const channels = Math.max(1, wav.channels);
  const frames = Math.floor(wav.data.length / channels);
  const mono = new Int16Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += wav.data[f * channels + c] ?? 0;
    mono[f] = Math.round(sum / channels);
  }
  if (wav.sampleRate === SAMPLE_RATE || frames === 0) return mono;
  const outLength = Math.max(1, Math.round((frames * SAMPLE_RATE) / wav.sampleRate));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const position = (i * wav.sampleRate) / SAMPLE_RATE;
    const index = Math.floor(position);
    const fraction = position - index;
    const a = mono[Math.min(index, frames - 1)] ?? 0;
    const b = mono[Math.min(index + 1, frames - 1)] ?? a;
    out[i] = Math.round(a + (b - a) * fraction);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Utterance detection (spec 13.2 steps 5-6).
// ---------------------------------------------------------------------------

type SpeechCallbacks = {
  onSpeechStart: () => void;
  onSpeechStop: () => void;
  onUtterance: (samples: Int16Array, endedAt: number) => void;
};

export class UtteranceDetector {
  private state: "silent" | "speaking" = "silent";
  private speechStartedAt = 0;
  private silenceSince = 0;
  private speechFrameCount = 0;
  private lastVoicedEnd = 0;
  private readonly buffer: Int16Array[] = [];

  constructor(private readonly callbacks: SpeechCallbacks) {}

  feed(frame: AudioFrame, now: number): void {
    const db = energyDbfs(frame.data);
    if (this.state === "silent") {
      if (db > ENERGY_THRESHOLD_DBFS) {
        this.state = "speaking";
        this.speechStartedAt = now;
        this.buffer.length = 0;
        this.buffer.push(frame.data);
        this.speechFrameCount = 1;
        this.lastVoicedEnd = 1;
        this.callbacks.onSpeechStart();
      }
      return;
    }
    this.buffer.push(frame.data);
    const speaking = db > ENERGY_THRESHOLD_DBFS;
    if (speaking) {
      this.silenceSince = 0;
      this.speechFrameCount += 1;
      this.lastVoicedEnd = this.buffer.length;
    } else if (this.silenceSince === 0) {
      this.silenceSince = now;
    }
    const ended =
      now - this.speechStartedAt >= MAX_UTTERANCE_MS ||
      (this.silenceSince !== 0 && now - this.silenceSince >= END_OF_SPEECH_MS);
    if (ended) this.endUtterance(now);
  }

  private endUtterance(now: number): void {
    const speechDurationMs = this.speechFrameCount * FRAME_MS;
    this.state = "silent";
    // Drop the trailing silence after the last voiced frame.
    const samples = concatInt16(this.buffer.slice(0, this.lastVoicedEnd));
    this.buffer.length = 0;
    this.silenceSince = 0;
    this.speechFrameCount = 0;
    this.lastVoicedEnd = 0;
    if (speechDurationMs >= MIN_UTTERANCE_MS && samples.length > 0) {
      this.callbacks.onUtterance(samples, now);
    }
    this.callbacks.onSpeechStop();
    // wall-clock cut is handled in feed via MAX_UTTERANCE_MS
  }
}

// ---------------------------------------------------------------------------
// stt / tts clients (spec 13.1, 13.3 rule 6: 5 second service timeout).
// ---------------------------------------------------------------------------

async function stt(config: Config, wav: Uint8Array): Promise<string> {
  const signal = AbortSignal.timeout(SERVICE_TIMEOUT_MS);
  const form = new FormData();
  form.append("file", new Blob([wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as unknown as ArrayBuffer], { type: "audio/wav" }), "utterance.wav");
  const response = await fetch(config.STT_URL + "/v1/transcribe", { method: "POST", body: form, signal });
  if (!response.ok) throw new Error(`stt returned ${response.status}`);
  const result = (await response.json()) as { text?: unknown };
  if (typeof result.text !== "string") throw new Error("stt returned no text");
  return result.text;
}

async function tts(config: Config, text: string): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(SERVICE_TIMEOUT_MS);
  // tts returns a WAV file body.
  const raw = await fetch(config.TTS_URL + "/v1/synthesize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!raw.ok) throw new Error(`tts returned ${raw.status}`);
  return new Uint8Array(await raw.arrayBuffer());
}

async function hubVoiceSessionEnd(config: Config, room: string): Promise<void> {
  const signal = AbortSignal.timeout(SERVICE_TIMEOUT_MS);
  await fetch(config.HUB_URL + "/internal/voice/sessions/end", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.INTERNAL_TOKEN}`,
    },
    body: JSON.stringify({ room }),
    signal,
  });
}

async function hubVoiceMessage(config: Config, agentId: string, operatorId: string, text: string): Promise<void> {
  const signal = AbortSignal.timeout(SERVICE_TIMEOUT_MS);
  const response = await fetch(config.HUB_URL + "/internal/voice/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.INTERNAL_TOKEN}`,
    },
    body: JSON.stringify({ agentId, operatorId, text }),
    signal,
  });
  if (!response.ok) throw new Error(`hub voice messages returned ${response.status}`);
}

function speakText(config: Config, text: string): Promise<Uint8Array> {
  return tts(config, text);
}

// ---------------------------------------------------------------------------
// RoomSession: one LiveKit room per voice call.
// ---------------------------------------------------------------------------

export class RoomSession {
  readonly room: Room;
  readonly agentId: string;
  readonly operatorId: string;
  readonly roomName: string;
  private readonly agentName: string;
  private readonly config: Config;
  private source: AudioSource | null = null;
  private track: LocalAudioTrack | null = null;
  private playing = false;
  private draining = false;
  private playGeneration = 0;
  private readonly queue: Int16Array[] = [];
  private lastSpeechAt = 0;
  private silenceTimer: ReturnType<typeof setInterval> | null = null;
  private hubSocket: WebSocket | null = null;
  private ended = false;

  constructor(
    agentId: string,
    operatorId: string,
    roomName: string,
    config: Config,
    agentName: string,
    private readonly onEnded: (session: RoomSession) => void,
  ) {
    this.agentId = agentId;
    this.operatorId = operatorId;
    this.roomName = roomName;
    this.config = config;
    this.agentName = agentName;
    this.room = new Room();
    this.room.on("trackSubscribed", (track, _publication, participant) => {
      if (participant === undefined || participant.identity === operatorId) {
        this.onTrackSubscribed(track);
      }
    });
    this.room.on("participantDisconnected", (participant) => {
      if (participant.identity === operatorId) this.end();
    });
    this.room.on("disconnected", () => {
      if (!this.ended) this.end();
    });
    this.lastSpeechAt = Date.now();
    this.silenceTimer = setInterval(() => this.checkSilence(), 10_000);
  }

  async connect(): Promise<void> {
    const accessToken = new AccessToken(this.config.LIVEKIT_API_KEY, this.config.LIVEKIT_API_SECRET, {
      identity: `voice-gateway-${this.agentId}`,
      ttl: 600,
    });
    accessToken.addGrant({
      room: this.roomName,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    } as VideoGrant);
    const token = await accessToken.toJwt();
    await this.room.connect(this.config.LIVEKIT_URL, token);
    const source = new AudioSource(SAMPLE_RATE, CHANNELS);
    this.source = source;
    const track = LocalAudioTrack.createAudioTrack("gateway", source);
    this.track = track;
    await this.room.localParticipant!.publishTrack(track, {} as unknown as import("@livekit/rtc-node").TrackPublishOptions);
    await this.connectHubEvents();
  }

  private async connectHubEvents(): Promise<void> {
    const url = new URL(this.config.HUB_URL);
    const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProtocol}//${url.host}/internal/voice/events?agentId=${encodeURIComponent(this.agentId)}`;
    const ws = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${this.config.INTERNAL_TOKEN}` } });
    this.hubSocket = ws;
    ws.on("message", (data) => {
      let event: unknown;
      try {
        event = JSON.parse(data.toString());
      } catch {
        return;
      }
      const e = event as { type?: string; payload?: Record<string, unknown> };
      if (e.type === "message.final") {
        const text = typeof e.payload?.text === "string" ? e.payload.text : "";
        if (text.length > 0) {
          let aloud = text.slice(0, 400);
          if (text.length > 400) aloud += " The full text is on the screen.";
          void this.speak(aloud);
        }
      } else if (e.type === "approval.requested") {
        const tool = typeof e.payload?.tool === "string" ? e.payload.tool : "this action";
        void this.speak(`Approval needed for ${tool}`);
      }
    });
    ws.on("error", () => {
      // The close handler reconnects; an unhandled error event would stop the process.
    });
    ws.on("close", () => {
      if (this.ended) return;
      // Reconnect briefly so the gateway does not miss approvals mid-call.
      setTimeout(() => {
        if (!this.ended) void this.connectHubEvents();
      }, 2_000);
    });
  }

  private onTrackSubscribed(track: import("@livekit/rtc-node").RemoteTrack): void {
    // Only audio tracks are transcribed.
    if (track.kind !== TrackKind.KIND_AUDIO) return;
    const stream = new AudioStream(track as unknown as import("@livekit/rtc-node").Track, SAMPLE_RATE, CHANNELS);
    const detector = new UtteranceDetector({
      onSpeechStart: () => {
        this.lastSpeechAt = Date.now();
        if (this.playing) this.stopPlayback(); // Spec 13.3 rule 2: barge-in.
      },
      onSpeechStop: () => {},
      onUtterance: (samples, endedAt) => void this.handleUtterance(samples, endedAt),
    });
    const reader = stream.getReader();
    const loop = async (): Promise<void> => {
      try {
        const result = await reader.read();
        if (result.done) return;
        detector.feed(result.value, Date.now());
        void loop();
      } catch {
        // The track ended or the room closed.
      }
    };
    void loop();
  }

  private async handleUtterance(samples: Int16Array, endedAt: number): Promise<void> {
    this.lastSpeechAt = Date.now();
    let text: string;
    try {
      text = await stt(this.config, pcmToWav(samples, SAMPLE_RATE, CHANNELS));
    } catch {
      await this.announceUnavailable();
      return;
    }
    if (!text.trim()) return;
    try {
      await hubVoiceMessage(this.config, this.agentId, this.operatorId, text.trim());
    } catch {
      // Hub unreachable: nothing more to do for this turn.
      return;
    }
    if (await this.speak(`Sent to ${this.agentName}`)) {
      voiceTurnSeconds.observe((Date.now() - endedAt) / 1000);
    }
  }

  async speak(text: string): Promise<boolean> {
    if (this.ended) return false;
    let wav: Uint8Array;
    try {
      wav = await speakText(this.config, text);
    } catch {
      await this.announceUnavailable();
      return false;
    }
    this.queue.push(toMono16k(wavToPcm(wav)));
    if (!this.playing) this.drain();
    return true;
  }

  private async drain(): Promise<void> {
    if (this.draining || this.ended) return;
    this.draining = true;
    this.playing = true;
    const generation = this.playGeneration;
    while (this.queue.length > 0 && !this.ended && generation === this.playGeneration) {
      const samples = this.queue.shift()!;
      for (let i = 0; i < samples.length; i += SAMPLES_PER_FRAME) {
        if (this.ended || generation !== this.playGeneration) break;
        const slice = samples.subarray(i, i + SAMPLES_PER_FRAME);
        if (this.source === null) break;
        // @livekit/rtc-node reads frame.data.buffer from byte 0, so pass a copy.
        void this.source.captureFrame(new AudioFrame(new Int16Array(slice), SAMPLE_RATE, CHANNELS, slice.length));
        await new Promise((resolve) => setTimeout(resolve, FRAME_MS));
      }
    }
    if (generation === this.playGeneration) {
      this.playing = false;
      this.draining = false;
    }
  }

  stopPlayback(): void {
    this.playGeneration += 1;
    this.playing = false;
    this.queue.length = 0;
    this.draining = false;
  }

  private async announceUnavailable(): Promise<void> {
    voiceUnavailableTotal.inc();
    try {
      await this.room.localParticipant!.publishData(
        new TextEncoder().encode(JSON.stringify({ type: "error", code: "voice_unavailable" })),
        { reliable: true },
      );
    } catch {
      // Data channel not ready yet.
    }
  }

  private checkSilence(): void {
    if (this.ended) return;
    if (Date.now() - this.lastSpeechAt > CALL_SILENCE_MS) this.end();
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.silenceTimer) clearInterval(this.silenceTimer);
    try {
      this.hubSocket?.close();
    } catch {
      // best effort
    }
    try {
      this.room.disconnect();
    } catch {
      // best effort
    }
    void hubVoiceSessionEnd(this.config, this.roomName).catch(() => {
      // Hub unreachable; the session ends on its own after the silence limit.
    });
    this.onEnded(this);
  }
}

// ---------------------------------------------------------------------------
// HTTP server: hub calls POST /rooms to ask the gateway to join a room.
// ---------------------------------------------------------------------------

const RoomsBodySchema = z.object({
  room: z.string().min(1),
  agentId: z.string().uuid(),
  operatorId: z.string().uuid(),
  agentName: z.string().optional(),
});

type RoomSessions = Map<string, RoomSession>;

function createApp(config: Config, sessions: RoomSessions): FastifyInstance {
  const app = Fastify({ logger: false });
  app.register(websocket);

  app.get("/healthz", async () => ({ status: "ok" }));

  app.post<{ Body: unknown }>("/rooms", async (request, reply) => {
    const parsed = RoomsBodySchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400).send({ error: "room, agentId and operatorId are required" });
      return;
    }
    const { room, agentId, operatorId, agentName } = parsed.data;
    const existing = sessions.get(agentId);
    if (existing) existing.end();
    const session = new RoomSession(agentId, operatorId, room, config, agentName ?? agentId, (ended) => {
      sessions.delete(ended.agentId);
    });
    sessions.set(agentId, session);
    try {
      await session.connect();
      reply.send({ ok: true });
    } catch (error) {
      sessions.delete(agentId);
      request.log.error({ err: error }, "Voice gateway room join failed");
      reply.code(502).send({ error: "Unable to join the LiveKit room" });
    }
  });

  return app;
}

function createMetricsApp(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.get("/metrics", async (_request, reply) => {
    reply.header("Content-Type", registry.contentType);
    return registry.metrics();
  });
  return app;
}

async function main(): Promise<void> {
  const config = configSchema.parse(process.env);
  const sessions: RoomSessions = new Map();
  const app = createApp(config, sessions);
  const metricsApp = createMetricsApp();

  await app.listen({ host: "0.0.0.0", port: config.PORT });
  await metricsApp.listen({ host: "0.0.0.0", port: config.METRICS_PORT });
  console.log({
    level: "info",
    message: "voice-gateway listening",
    port: config.PORT,
    metricsPort: config.METRICS_PORT,
  });
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  void main();
}
