/** Narration audio is requested once and kept between runs. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test, expect } from "@playwright/test";
import { getGlobalOutputDir, setGlobalOutputDir } from "../src/hud-registry.js";
import type { TtsFunction } from "../src/setup.js";
import { fetchTtsAudio } from "../src/tts-cache.js";
import { createVideoScript } from "../src/video-script.js";
import { toneWav } from "./support/fake-tts.js";

const state = (globalThis as any).__qaHudGlobal;
let previousOutputDir: string;
let cacheDir: string;

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "runs once");
  previousOutputDir = getGlobalOutputDir();
  const outDir = testInfo.outputPath("out");
  setGlobalOutputDir(relative(process.cwd(), outDir));
  cacheDir = join(outDir, "tts-cache");
  state.ttsCache = undefined;
});
test.afterEach(() => {
  if (previousOutputDir) setGlobalOutputDir(previousOutputDir);
  state.ttsCache = undefined;
  delete process.env.QA_HUD_TTS_CACHE;
});

/** Forget what this process fetched, like a new worker or a new run. */
const newProcess = () => { state.ttsCache = undefined; };

function countingTts(cacheKey?: string, durationMs = 100) {
  const calls: string[] = [];
  const tts: TtsFunction = async (text) => {
    calls.push(text);
    await new Promise((r) => setTimeout(r, 20));
    return toneWav(durationMs);
  };
  if (cacheKey) tts.cacheKey = cacheKey;
  return { tts, calls };
}

test("identical narrations share one request, across APIs", async () => {
  const { tts, calls } = countingTts();
  await createVideoScript().segment("same").segment("same").segment("other").prepare(tts);
  await fetchTtsAudio("same", tts);
  expect(calls).toEqual(["same", "other"]);
});

test("audio of a provider with a cacheKey is reused by the next run", async () => {
  const first = countingTts("voice-a");
  const audio = await fetchTtsAudio("Hello", first.tts);
  newProcess();
  const second = countingTts("voice-a");
  expect((await fetchTtsAudio("Hello", second.tts)).equals(audio)).toBe(true);
  expect(second.calls).toEqual([]);
  // Generated files stay out of git
  expect(readFileSync(join(cacheDir, "../.gitignore"), "utf-8")).toBe("*\n");
});

test("another voice or another function never gets cached audio", async () => {
  await fetchTtsAudio("Hello", countingTts("voice-a").tts);
  const otherVoice = countingTts("voice-b");
  const anonymous = countingTts();
  const otherAnonymous = countingTts();
  for (const { tts, calls } of [otherVoice, anonymous, otherAnonymous]) {
    await fetchTtsAudio("Hello", tts);
    expect(calls).toHaveLength(1);
  }
  // Functions without a cacheKey aren't kept on disk
  expect(readdirSync(cacheDir)).toHaveLength(2);
});

test("failures and unusable audio aren't cached", async () => {
  let calls = 0;
  const flaky: TtsFunction = async () => {
    if (++calls === 1) throw new Error("busy");
    return calls === 2 ? Buffer.alloc(0) : toneWav(100);
  };
  flaky.cacheKey = "flaky";
  await expect(fetchTtsAudio("Hello", flaky)).rejects.toThrow("busy");
  expect(await fetchTtsAudio("Hello", flaky)).toHaveLength(0);
  expect(existsSync(cacheDir)).toBe(false);
  newProcess();
  await fetchTtsAudio("Hello", flaky);
  expect(calls).toBe(3);

  // A damaged file is fetched again
  writeFileSync(join(cacheDir, readdirSync(cacheDir)[0]), "RIFF");
  newProcess();
  await fetchTtsAudio("Hello", flaky);
  expect(calls).toBe(4);
});

test("URL providers are cached without writing the URL or the text to disk", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => { urls.push(url); return new Response(new Uint8Array(toneWav(100))); }) as any;
  try {
    const url = "https://tts.invalid/?key=k3y&text=%s";
    await fetchTtsAudio("Private words", url);
    newProcess();
    await fetchTtsAudio("Private words", url);
    expect(urls).toEqual(["https://tts.invalid/?key=k3y&text=Private%20words"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const files = readdirSync(cacheDir);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^[0-9a-f]{64}\.wav$/);
  expect(readFileSync(join(cacheDir, files[0])).equals(toneWav(100))).toBe(true);
});

test("QA_HUD_TTS_CACHE=0 turns the disk cache off", async () => {
  await fetchTtsAudio("Hello", countingTts("voice-a").tts);
  newProcess();
  process.env.QA_HUD_TTS_CACHE = "0";
  const { tts, calls } = countingTts("voice-a");
  await fetchTtsAudio("Hello", tts);
  expect(calls).toHaveLength(1);
});
