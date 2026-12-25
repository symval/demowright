/**
 * TTS fetching shared by the helpers and createVideoScript().
 *
 * Audio is cached in memory for the process, and on disk in
 * `<outputDir>/tts-cache` so unchanged narration isn't generated again on the
 * next run. Set QA_HUD_TTS_CACHE=0 to turn the disk cache off.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getGlobalOutputDir } from "./hud-registry.js";
import { ensureOutputDir } from "./output-dir.js";
import type { TtsFunction } from "./setup.js";

export type TtsProviderType = string | TtsFunction;

type MemoryCache = {
  audio: Map<string, Promise<Buffer>>;
  /** Identity of function providers without a cacheKey — never persisted. */
  functionIds: WeakMap<TtsFunction, number>;
  nextFunctionId: number;
};

// Process-global — module instances may differ between worker and test code
function memoryCache(): MemoryCache {
  const state = (globalThis as any).__qaHudGlobal;
  return (state.ttsCache ??= { audio: new Map(), functionIds: new WeakMap(), nextFunctionId: 0 });
}

/** Cache key, hashed because URL templates may contain API keys. */
function cacheKeyFor(text: string, provider: TtsProviderType): { key: string; persistent: boolean } {
  let identity: string[];
  let persistent = true;
  if (typeof provider === "string") {
    identity = ["url", provider];
  } else if (provider.cacheKey) {
    identity = ["function", provider.cacheKey];
  } else {
    const cache = memoryCache();
    let id = cache.functionIds.get(provider);
    if (id === undefined) cache.functionIds.set(provider, (id = cache.nextFunctionId++));
    identity = ["anonymous", String(id)];
    persistent = false;
  }
  const key = createHash("sha256").update(JSON.stringify([...identity, text])).digest("hex");
  return { key, persistent: persistent && process.env.QA_HUD_TTS_CACHE !== "0" };
}

/** Only complete, non-empty WAV audio is worth keeping on disk. */
function isWavAudio(buf: Buffer): boolean {
  if (buf.length <= 44 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") return false;
  const dataOffset = buf.indexOf("data");
  return dataOffset >= 0 && buf.length > dataOffset + 8;
}

function readCached(key: string): Buffer | undefined {
  try {
    const buf = readFileSync(join(join(process.cwd(), getGlobalOutputDir()), "tts-cache", `${key}.wav`));
    return isWavAudio(buf) ? buf : undefined;
  } catch {
    return undefined;
  }
}

function writeCached(key: string, buf: Buffer): void {
  if (!isWavAudio(buf)) return;
  let tmpPath: string | undefined;
  try {
    const dir = ensureOutputDir(join(process.cwd(), getGlobalOutputDir()), "tts-cache");
    // Write + rename so another worker never reads a partial file
    tmpPath = join(dir, `${key}.${process.pid}.tmp`);
    writeFileSync(tmpPath, buf);
    renameSync(tmpPath, join(dir, `${key}.wav`));
  } catch {
    // Read-only or full disk — the cache is optional
    if (tmpPath) try { unlinkSync(tmpPath); } catch {}
  }
}

async function requestAudio(text: string, provider: TtsProviderType): Promise<Buffer> {
  if (typeof provider === "string") {
    const url = provider.replace(/%s/g, encodeURIComponent(text));
    const res = await fetch(url);
    if (!res.ok) throw new Error(`TTS fetch ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  const result = await provider(text);
  return Buffer.isBuffer(result) ? result : Buffer.from(result);
}

/** Whether audio for `text` is already available or on its way in this process. */
export function hasTtsAudio(text: string, provider: TtsProviderType): boolean {
  return memoryCache().audio.has(cacheKeyFor(text, provider).key);
}

/** Fetch audio from a TTS provider (cached; identical concurrent requests share one call). */
export function fetchTtsAudio(text: string, provider: TtsProviderType): Promise<Buffer> {
  const { audio } = memoryCache();
  const { key, persistent } = cacheKeyFor(text, provider);
  const existing = audio.get(key);
  if (existing) return existing;

  const pending = (async () => {
    const cached = persistent ? readCached(key) : undefined;
    if (cached) return cached;
    const buf = await requestAudio(text, provider);
    if (persistent) writeCached(key, buf);
    return buf;
  })();
  audio.set(key, pending);
  // Don't cache failures
  pending.catch(() => {
    if (audio.get(key) === pending) audio.delete(key);
  });
  return pending;
}
