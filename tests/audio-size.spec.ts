/** Offline Web Audio graph fixture: no browser or output device is used. */
import { runInNewContext } from "node:vm";
import { test, expect } from "@playwright/test";
import { generateAudioCaptureScript } from "../src/audio-capture.js";
import { readFileSync } from "node:fs";
import { AudioWriter } from "../src/audio-writer.js";
import { applyHud } from "../src/setup.js";
import { createVideoScript } from "../src/video-script.js";

test("audio tap forwards signal, skips silence, and preserves both channels", () => {
  const sent: { samples: number[]; rate: number }[] = [];
  const processors: any[] = [];
  class AudioNode {
    connect(destination: unknown) { return destination; }
    disconnect() {}
  }
  class AudioDestinationNode extends AudioNode {
    constructor(public context: unknown) { super(); }
  }
  class HTMLMediaElement { play() { return Promise.resolve(); } }
  // Chunks arrive as base64 of the raw float32 samples
  const decode = (chunk: unknown): number[] => {
    expect(typeof chunk).toBe("string");
    return Array.from(new Float32Array(Uint8Array.from(Buffer.from(chunk as string, "base64")).buffer));
  };
  const window = { btoa, __qaHudAudioChunk: (chunk: unknown, rate: number) => sent.push({ samples: decode(chunk), rate }) };
  runInNewContext(generateAudioCaptureScript(), { window, AudioNode, AudioDestinationNode, HTMLMediaElement });
  for (let index = 0; index < 5; index++) {
    const context = {
      sampleRate: 24000, state: "running",
      createGain: () => new AudioNode(),
      createScriptProcessor: () => {
        const processor = new AudioNode();
        processors.push(processor);
        return processor;
      },
    };
    new AudioNode().connect(new AudioDestinationNode(context));
  }
  const process = (processor: any, leftValue: number, rightValue: number) => {
    const input = [new Float32Array(4096).fill(leftValue), new Float32Array(4096).fill(rightValue)];
    const output = [new Float32Array(4096), new Float32Array(4096)];
    processor.onaudioprocess({
      inputBuffer: { numberOfChannels: 2, getChannelData: (channel: number) => input[channel] },
      outputBuffer: { numberOfChannels: 2, getChannelData: (channel: number) => output[channel] },
    });
    expect(Array.from(output[0])).toEqual(Array.from(input[0]));
    expect(Array.from(output[1])).toEqual(Array.from(input[1]));
  };
  for (const processor of processors) {
    process(processor, 0.25, -0.5);
    for (let index = 0; index < 64; index++) process(processor, 0, 0);
    process(processor, 0.00001, -0.00001);
  }
  expect(sent).toHaveLength(5);
  expect(sent.every((chunk) => chunk.rate === 24000 && chunk.samples.length === 8192)).toBe(true);
  expect(sent[0].samples.slice(0, 4)).toEqual([0.25, -0.5, 0.25, -0.5]);
  process(processors[0], 0, 0.5);
  expect(sent).toHaveLength(6);
  expect(sent[5].samples.slice(0, 2)).toEqual([0, 0.5]);
});

test("AudioWriter decodes base64 to exactly the samples a number array gives", () => {
  // Includes values beyond full scale, which must survive until the final mix
  const samples = Float32Array.from({ length: 8191 }, (_, i) => Math.sin(i / 7) * 1.7);
  const convert = (chunk: number[] | Float32Array | string) => {
    const writer = new AudioWriter();
    writer.addChunk(chunk, 44100);
    expect(writer.totalSamples).toBe(samples.length);
    return Buffer.from(writer.toFloat32().buffer);
  };
  const expected = convert(Array.from(samples));
  expect(convert(samples).equals(expected)).toBe(true);
  expect(convert(Buffer.from(samples.buffer).toString("base64")).equals(expected)).toBe(true);
});

test("mono narration remains a bounded 24 kHz mono WAV", async ({ browser }) => {
  // A silent synthetic WAV is sufficient to exercise composition and timing.
  const wav = Buffer.alloc(44 + 24000);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(24000, 40);
  const context = await browser.newContext();
  try {
    await applyHud(context, { actionDelay: 0, tts: async () => wav });
    const page = await context.newPage();
    await page.setContent("<h1>offline mono fixture</h1>");
    const result = await createVideoScript().segment("Mono fixture.", async () => {}).render(page, { baseName: "mono-fixture" });
    const output = readFileSync(result.wavPath!);
    expect(output.readUInt16LE(22)).toBe(1);
    expect(output.readUInt32LE(24)).toBe(24000);
    expect(output.length).toBeLessThan(60000);
    expect(output.readUInt32LE(40)).toBeGreaterThanOrEqual(24000);
  } finally {
    await context.close();
  }
});
