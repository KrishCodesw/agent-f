import { describe, expect, it } from "vitest";
import { AudioFrame } from "@livekit/rtc-node";
import { UtteranceDetector, pcmToWav, toMono16k, wavToPcm } from "../src/main.js";

const SAMPLE_RATE = 16_000;
const FRAME_MS = 20;
const SAMPLES_PER_FRAME = (SAMPLE_RATE * FRAME_MS) / 1000;

function frame(amplitude: number): AudioFrame {
  const data = new Int16Array(SAMPLES_PER_FRAME);
  for (let i = 0; i < data.length; i++) data[i] = amplitude;
  return new AudioFrame(data, SAMPLE_RATE, 1, SAMPLES_PER_FRAME);
}

const SILENCE = frame(0);
const SPEECH = frame(3000);

describe("UtteranceDetector", () => {
  it("ignores utterances shorter than 300 ms", () => {
    let utterances = 0;
    const d = new UtteranceDetector({
      onSpeechStart: () => {},
      onSpeechStop: () => {},
      onUtterance: () => {
        utterances += 1;
      },
    });
    let now = 0;
    for (let i = 0; i < 10; i++) {
      d.feed(SPEECH, now);
      now += FRAME_MS;
    }
    for (let i = 0; i < 40; i++) {
      d.feed(SILENCE, now);
      now += FRAME_MS;
    }
    expect(utterances).toBe(0);
  });

  it("emits an utterance longer than 300 ms after 700 ms silence", () => {
    const utterances: Int16Array[] = [];
    const d = new UtteranceDetector({
      onSpeechStart: () => {},
      onSpeechStop: () => {},
      onUtterance: (samples) => {
        utterances.push(samples);
      },
    });
    let now = 0;
    for (let i = 0; i < 25; i++) {
      d.feed(SPEECH, now);
      now += FRAME_MS;
    }
    for (let i = 0; i < 36; i++) {
      d.feed(SILENCE, now);
      now += FRAME_MS;
    }
    expect(utterances.length).toBe(1);
    expect(utterances[0]!.length).toBeGreaterThanOrEqual(25 * SAMPLES_PER_FRAME);
  });

  it("calls onSpeechStart when energy crosses the threshold", () => {
    let starts = 0;
    const d = new UtteranceDetector({
      onSpeechStart: () => {
        starts += 1;
      },
      onSpeechStop: () => {},
      onUtterance: () => {},
    });
    d.feed(SPEECH, 0);
    expect(starts).toBe(1);
  });

  it("cuts utterances longer than 30 seconds", () => {
    let utterances = 0;
    const d = new UtteranceDetector({
      onSpeechStart: () => {},
      onSpeechStop: () => {},
      onUtterance: () => {
        utterances += 1;
      },
    });
    let now = 0;
    while (now <= 30_000) {
      d.feed(SPEECH, now);
      now += FRAME_MS;
    }
    expect(utterances).toBe(1);
  });
});

describe("WAV helpers", () => {
  it("round-trips 16 kHz mono PCM", () => {
    const samples = new Int16Array(3200);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.round(Math.sin(i / 8) * 12000);
    const parsed = wavToPcm(pcmToWav(samples, 16_000, 1));
    expect(parsed.sampleRate).toBe(16_000);
    expect(parsed.channels).toBe(1);
    expect(Array.from(parsed.data)).toEqual(Array.from(samples));
  });

  it("resamples stereo TTS output to 16 kHz mono", () => {
    const stereo = new Int16Array(88_200);
    for (let i = 0; i < stereo.length; i += 2) {
      stereo[i] = 1000;
      stereo[i + 1] = 2000;
    }
    const mono = toMono16k({ data: stereo, sampleRate: 44_100, channels: 2 });
    expect(mono.length).toBe(16_000);
    expect(mono[0]).toBe(1500);
    expect(mono[mono.length - 1]).toBe(1500);
  });
});
