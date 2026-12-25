/**
 * CJS preload for NODE_OPTIONS="--require demowright/register" (zero test changes).
 *
 *   NODE_OPTIONS="--require demowright/register" npx playwright test
 *
 * Patches Browser.newContext() to automatically inject demowright.
 *
 * Config via env vars: QA_HUD=0, QA_HUD_CURSOR=0, QA_HUD_KEYBOARD=0,
 *   QA_HUD_DELAY=200, QA_HUD_CURSOR_STYLE=dot, QA_HUD_KEY_FADE=2000,
 *   QA_HUD_VIDEO_PRESET=fast, QA_HUD_VIDEO_CRF=28
 */
"use strict";

if (process.env.QA_HUD === "0") {
  // Explicitly disabled
} else {
  const Module = require("node:module");
  const originalLoad = Module._load;
  let contextProtoPatched = false;

  // Track the current spec file for naming output videos
  const g = globalThis;
  if (!g.__qaHudGlobal) g.__qaHudGlobal = { audioSegments: new Map() };

  function patchPlaywrightCore(core) {
    if (contextProtoPatched || !core) return;
    contextProtoPatched = true;

    // Patch each browser type's launch method
    for (const browserType of [core.chromium, core.firefox, core.webkit]) {
      if (!browserType?.launch) continue;

      const origLaunch = browserType.launch.bind(browserType);
      browserType.launch = async function (...args) {
        const browser = await origLaunch(...args);
        patchBrowser(browser);
        return browser;
      };
    }
  }

  if (process.versions.bun) {
    // Bun's require() doesn't go through Module._load, so patch the
    // playwright-core singleton directly (loaded from the project root).
    try {
      patchPlaywrightCore(require(require.resolve("playwright-core", { paths: [process.cwd()] })));
    } catch (e) {
      console.warn("[demowright] Could not load playwright-core under bun:", e.message);
    }
  } else {
    Module._load = function qaHudLoad(request, parent, isMain) {
      const result = originalLoad.call(this, request, parent, isMain);
      if (request === "playwright-core") patchPlaywrightCore(result);
      return result;
    };
  }

  function patchBrowser(browser) {
    if (browser.__qaHudPatched) return;
    browser.__qaHudPatched = true;

    const origNewContext = browser.newContext.bind(browser);
    browser.newContext = async function (...args) {
      const context = await origNewContext(...args);
      await applyHudToContext(context);
      return context;
    };
  }

  // Number from an env var; 0 is a valid value, blank or invalid is not.
  function numberFromEnv(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === "") return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
  }

  // Built-in espeak-ng voice, or false when it isn't installed. Resolved once
  // per process.
  let espeakTtsPromise = null;
  function getEspeakTts() {
    if (!espeakTtsPromise) espeakTtsPromise = createEspeakTts().catch(() => false);
    return espeakTtsPromise;
  }

  async function createEspeakTts() {
    const { execFile } = require("node:child_process");
    const { cpus } = require("node:os");
    const run = (args) => new Promise((resolve, reject) => {
      const child = execFile("espeak-ng", args, { encoding: "buffer", maxBuffer: 10 * 1024 * 1024 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)));
      child.stdin.on("error", () => {});
      child.stdin.end();
    });

    const version = (await run(["--version"])).toString().trim();

    // Leave a core free: narration may be generated while a video is recorded
    let slots = Math.max(1, cpus().length - 1);
    const waiting = [];
    const voiceArgs = ["-s", "160", "-p", "50"];
    async function espeakTts(text) {
      if (slots > 0) slots--;
      else await new Promise((resolve) => waiting.push(resolve));
      try {
        return await run(["--stdout", ...voiceArgs, text]);
      } finally {
        const next = waiting.shift();
        if (next) next();
        else slots++;
      }
    }
    espeakTts.cacheKey = JSON.stringify(["espeak-ng", version, voiceArgs]);
    return espeakTts;
  }

  let applyHudCache = null;
  async function applyHudToContext(context) {
    // Detect spec filename from the call stack or Playwright context metadata
    try {
      const stack = new Error().stack || "";
      const specMatch = stack.match(/([\/\\][\w.-]+\.spec\.[tj]s)/);
      if (specMatch) {
        const path = require("node:path");
        g.__qaHudGlobal.currentSpec = path.basename(specMatch[1]).replace(/\.spec\.[tj]s$/, "");
      }
    } catch {}
    try {
      if (!applyHudCache) {
        // Published packages contain dist/, while source checkouts can run
        // without a build. Do not require unpublished TypeScript at runtime.
        const { existsSync } = require("node:fs");
        const { join } = require("node:path");
        const { pathToFileURL } = require("node:url");
        const builtSetup = join(__dirname, "dist", "setup.mjs");
        const setupPath = existsSync(builtSetup) ? builtSetup : join(__dirname, "src", "setup.ts");
        const mod = await import(pathToFileURL(setupPath).href);
        applyHudCache = mod.applyHud;
      }
      const ttsUrl = process.env.QA_HUD_TTS || false;
      // URL template from env, else a function provider set by withDemowright()
      let tts = ttsUrl || (typeof g.__qaHudGlobal.tts === "function" ? g.__qaHudGlobal.tts : false);
      // Built-in Gemini TTS provider
      if (process.env.GEMINI_API_KEY && !tts) {
        const apiKey = process.env.GEMINI_API_KEY;
        tts = async function geminiTts(text) {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${apiKey}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ parts: [{ text }] }],
                generationConfig: {
                  responseModalities: ["AUDIO"],
                  speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
                },
              }),
            },
          );
          if (!res.ok) throw new Error(`Gemini TTS ${res.status}`);
          const json = await res.json();
          const b64 = json.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (!b64) throw new Error("No audio in Gemini response");
          const pcm = Buffer.from(b64, "base64");
          // Wrap raw PCM (s16le 24kHz mono) in WAV header
          const hdr = Buffer.alloc(44);
          hdr.write("RIFF", 0); hdr.writeUInt32LE(36 + pcm.length, 4);
          hdr.write("WAVE", 8); hdr.write("fmt ", 12);
          hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20);
          hdr.writeUInt16LE(1, 22); hdr.writeUInt32LE(24000, 24);
          hdr.writeUInt32LE(48000, 28); hdr.writeUInt16LE(2, 32);
          hdr.writeUInt16LE(16, 34); hdr.write("data", 36);
          hdr.writeUInt32LE(pcm.length, 40);
          return Buffer.concat([hdr, pcm]);
        };
        tts.cacheKey = "gemini/gemini-2.5-flash-preview-tts/Kore";
      }

      // Fallback: espeak-ng (free, no API key needed)
      if (!tts) tts = await getEspeakTts();

      // Output directory
      const outputDir = process.env.QA_HUD_OUTPUT_DIR || ".demowright";

      // Audio capture: QA_HUD_AUDIO can be a path template or "1" for auto-path
      let audio = false;
      if (process.env.QA_HUD_AUDIO) {
        const val = process.env.QA_HUD_AUDIO;
        if (val === "1") {
          audio = true;
        } else {
          audio = val;
        }
      }

      const opts = {
        cursor: process.env.QA_HUD_CURSOR !== "0",
        keyboard: process.env.QA_HUD_KEYBOARD !== "0",
        cursorStyle: process.env.QA_HUD_CURSOR_STYLE || "default",
        keyFadeMs: numberFromEnv("QA_HUD_KEY_FADE", 1500),
        actionDelay: numberFromEnv("QA_HUD_DELAY", 120),
        tts,
        audio,
        outputDir,
        videoPreset: process.env.QA_HUD_VIDEO_PRESET || undefined,
        videoCrf: numberFromEnv("QA_HUD_VIDEO_CRF", undefined),
      };
      // Playwright's own contexts may render in the background while the next
      // test runs; browser.close() waits for whatever is left.
      await applyHudCache(context, opts, { deferRender: true });
    } catch (e) {
      console.warn("[demowright] Failed to apply HUD:", e.message);
    }
  }
}
