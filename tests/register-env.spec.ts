/**
 * register.cjs options and built-in espeak-ng voice, without a browser: a
 * child process loads a copy of it next to a stub setup module that records
 * what applyHud() receives.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { test, expect, type TestInfo } from "@playwright/test";
import { fakeBin } from "./support/fake-bin.js";

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "runs once");
  // register.cjs hooks Module._load, which bun's require doesn't route through
  test.skip(!!process.versions.bun, "register approach needs Node.js");
});

/** Runs `body` (which may call newContext(env) → applyHud options) and returns its result. */
function runRegister(testInfo: TestInfo, body: string, env: Record<string, string> = {}) {
  const root = testInfo.outputPath("pkg");
  mkdirSync(join(root, "dist"), { recursive: true });
  mkdirSync(join(root, "node_modules/playwright-core"), { recursive: true });
  cpSync("register.cjs", join(root, "register.cjs"));
  writeFileSync(join(root, "dist/setup.mjs"), "export async function applyHud(context, options) { globalThis.applied = options; }");
  writeFileSync(join(root, "node_modules/playwright-core/index.js"),
    "exports.chromium = { launch: async () => ({ newContext: async () => ({}) }) };");
  writeFileSync(join(root, "main.cjs"), `
    require("./register.cjs");
    (async () => {
      const browser = await require("playwright-core").chromium.launch();
      async function newContext(env = {}) {
        Object.assign(process.env, env);
        await browser.newContext();
        return globalThis.applied;
      }
      console.log(JSON.stringify(await (async () => { ${body} })()));
    })();
  `);
  const out = execFileSync(process.execPath, [join(root, "main.cjs")], {
    encoding: "utf-8",
    env: { PATH: process.env.PATH!, NODE_OPTIONS: "", ...env },
  });
  return JSON.parse(out);
}

test("a delay or key fade of 0 is honoured, blank or invalid means default", ({}, testInfo) => {
  const result = runRegister(testInfo, `
    const seen = [];
    for (const value of [undefined, "0", "", " ", "abc", "250"]) {
      if (value !== undefined) Object.assign(process.env, { QA_HUD_DELAY: value, QA_HUD_KEY_FADE: value });
      const { actionDelay, keyFadeMs } = await newContext();
      seen.push([actionDelay, keyFadeMs]);
    }
    return seen;
  `);
  expect(result).toEqual([[120, 1500], [0, 0], [120, 1500], [120, 1500], [120, 1500], [250, 250]]);
});

test("espeak-ng is checked once and narrates several lines at a time", ({}, testInfo) => {
  test.skip(process.platform === "win32", "stand-in tools are shell scripts");
  const log = testInfo.outputPath("espeak.log");
  const path = fakeBin(testInfo.outputPath("bin"), {
    "espeak-ng": `
      const fs = require("node:fs");
      const text = process.argv.at(-1), log = (event) => fs.appendFileSync(${JSON.stringify(log)}, event + "\\n");
      if (text === "--version") { log("version"); console.log("eSpeak NG 1.0"); process.exit(); }
      if (text === "fail") process.exit(1);
      log("start");
      setTimeout(() => { log("end"); process.stdout.write(Buffer.from([0xff, 0x00, 0xfe])); }, 300);`,
  });
  const lines = 2 * cpus().length;
  const result = runRegister(testInfo, `
    const first = await newContext();
    const second = await newContext();
    const audio = await Promise.all(Array.from({ length: ${lines} }, (_, i) => second.tts("line " + i)));
    return {
      sameKey: !!first.tts.cacheKey && first.tts.cacheKey === second.tts.cacheKey,
      audio: audio.map((a) => Buffer.isBuffer(a) && a.toString("hex")),
      failure: await second.tts("fail").then(() => "resolved", () => "rejected"),
      afterFailure: (await second.tts("again")).length,
    };
  `, { PATH: path });

  expect(result.sameKey).toBe(true);
  expect(result.audio).toEqual(Array(lines).fill("ff00fe"));
  expect(result.failure).toBe("rejected");
  expect(result.afterFailure).toBe(3);

  const events = readFileSync(log, "utf-8").trim().split("\n");
  expect(events.filter((e) => e === "version")).toHaveLength(1);
  let running = 0;
  let mostRunning = 0;
  for (const event of events) {
    running += event === "start" ? 1 : event === "end" ? -1 : 0;
    mostRunning = Math.max(mostRunning, running);
  }
  const limit = Math.max(1, cpus().length - 1);
  expect(mostRunning).toBeLessThanOrEqual(limit);
  if (limit > 1) expect(mostRunning).toBeGreaterThan(1);
});
