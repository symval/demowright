/**
 * Rendering must not block the worker: ffmpeg runs in the background, one
 * encode at a time, and is finished by the time the browser has closed.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { test, expect, type Browser, type TestInfo } from "@playwright/test";
import { narrate } from "../src/helpers.js";
import { applyHud } from "../src/setup.js";
import { buildFfmpegCommand, createVideoScript } from "../src/video-script.js";
import { fakeBin, fakeFfmpeg, readRuns } from "./support/fake-bin.js";
import { fakeTts } from "./support/fake-tts.js";

const originalPath = process.env.PATH;

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "runs once");
  test.skip(process.platform === "win32", "stand-in tools are shell scripts");
});
test.afterEach(() => { process.env.PATH = originalPath; });

async function recordedContext(browser: Browser, testInfo: TestInfo, ffmpegMs: number) {
  const logPath = testInfo.outputPath("ffmpeg.log");
  process.env.PATH = fakeBin(testInfo.outputPath("bin"), fakeFfmpeg(logPath, ffmpegMs));
  const outDir = testInfo.outputPath("out");
  const context = await browser.newContext({ recordVideo: { dir: testInfo.outputPath("video") } });
  await applyHud(context, { audio: true, tts: fakeTts, actionDelay: 0, outputDir: relative(process.cwd(), outDir) });
  return { context, outDir, logPath };
}

test("context.close() waits for the MP4 without blocking the event loop", async ({ browser }, testInfo) => {
  const { context, outDir, logPath } = await recordedContext(browser, testInfo, 1500);
  const page = await context.newPage();
  await page.setContent("<h1>render</h1>");
  await createVideoScript().segment("Hello.", async () => {}).render(page, { outputDir: outDir, baseName: "render" });

  let last = performance.now();
  let stallMs = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    stallMs = Math.max(stallMs, now - last);
    last = now;
  }, 10);
  await context.close();
  await new Promise((r) => setTimeout(r, 30)); // let a delayed tick be counted
  clearInterval(timer);

  expect(existsSync(join(outDir, "render.mp4"))).toBe(true);
  expect(readRuns(logPath)).toHaveLength(1);
  expect(stallMs).toBeLessThan(1000);
  // Intermediates and the linked video are gone
  expect(readdirSync(join(outDir, "tmp"))).toEqual([]);
});

test("a failed render leaves the intermediate files under their own names", async ({ browser }, testInfo) => {
  const { context, outDir } = await recordedContext(browser, testInfo, 0);
  process.env.PATH = fakeBin(testInfo.outputPath("bin"), { ffmpeg: "process.exit(1);" });
  const page = await context.newPage();
  await page.setContent("<h1>render</h1>");
  await createVideoScript().segment("Hello.", async () => {}).render(page, { outputDir: outDir, baseName: "render" });
  await context.close();
  expect(readdirSync(join(outDir, "tmp")).sort()).toEqual(["render-chapters.txt", "render.srt", "render.wav"]);
});

test("every page of a context gets its own video", async ({ browser }, testInfo) => {
  const { context, outDir, logPath } = await recordedContext(browser, testInfo, 100);
  const first = await context.newPage();
  await first.setContent("<h1>first</h1>");
  await narrate(first, "First page.");
  const second = await context.newPage();
  await second.setContent("<h1>second</h1>");
  await narrate(second, "Second page, with a longer narration.");
  await context.close();

  const runs = readRuns(logPath);
  expect(runs).toHaveLength(2);
  const [firstOut, secondOut] = runs.map((run) => run.args.at(-1)!);
  expect(secondOut).toBe(firstOut.replace(/\.mp4$/, "-2.mp4"));
  expect(existsSync(firstOut) && existsSync(secondOut)).toBe(true);
  // The second page opened after the narration started, so its audio is trimmed, not its video
  const args = runs[1].args;
  const [videoSeek, audioSeek] = args.flatMap((arg, i) => (arg === "-ss" ? [Number(args[i + 1])] : []));
  expect(videoSeek).toBe(0);
  expect(audioSeek).toBeGreaterThan(0.4);
  // The shared audio track is removed only after the last page
  expect(readdirSync(join(outDir, "tmp"))).toEqual([]);
});

test("a later page keeps sound that only the page itself makes", async ({ browser }, testInfo) => {
  const { context, logPath } = await recordedContext(browser, testInfo, 100);
  const first = await context.newPage();
  await first.setContent("<h1>first</h1>");
  await first.waitForTimeout(1500);
  const second = await context.newPage();
  await second.goto("data:text/html,<h1>second</h1>");
  await second.waitForTimeout(1000);
  await second.evaluate(async () => {
    const audio = new AudioContext();
    await audio.resume();
    const tone = audio.createOscillator();
    tone.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 1);
  });
  await second.waitForTimeout(1500);
  await context.close();

  const runs = readRuns(logPath);
  expect(runs).toHaveLength(2);
  // The audio starts with the tone, a second into this page: trim the video up to it, not the audio
  const args = runs[1].args;
  const seeks = args.flatMap((arg, i) => (arg === "-ss" ? [Number(args[i + 1])] : []));
  expect(seeks).toHaveLength(1);
  expect(seeks[0]).toBeGreaterThan(0.8);
});

const childOutDir = ".demowright/render-queue-test";

/** Run the two recorded tests of the child config. Throws if that run fails. */
function runChildTests(testInfo: TestInfo, ffmpegMs: number, env: Record<string, string> = {}) {
  const logPath = testInfo.outputPath("ffmpeg.log");
  const testLog = testInfo.outputPath("tests.log");
  rmSync(childOutDir, { recursive: true, force: true });
  const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
  execFileSync(process.execPath, [cli, "test", "--config", "tests/fixtures/render-queue/playwright.config.ts"], {
    stdio: "pipe",
    env: {
      ...process.env,
      NODE_OPTIONS: "",
      PATH: fakeBin(testInfo.outputPath("bin"), fakeFfmpeg(logPath, ffmpegMs)),
      TEST_LOG: testLog,
      ...env,
    },
  });
  return { logPath, testLog };
}

test("the next test starts while the previous video renders", async ({}, testInfo) => {
  test.setTimeout(60_000);
  const { logPath, testLog } = runChildTests(testInfo, 4000);

  const runs = readRuns(logPath);
  const starts = readFileSync(testLog, "utf-8").trim().split("\n").map(Number);
  // Both renders finished before the worker exited, one after the other
  expect(runs).toHaveLength(2);
  expect(runs[1].start).toBeGreaterThanOrEqual(runs[0].end);
  // The second test didn't wait for the first render
  expect(starts[1]).toBeLessThan(runs[0].end);
  // Both tests use the same baseName, yet each render has its own audio
  const wavs = runs.map((run) => Object.entries(run.inputs).find(([file]) => file.endsWith(".wav"))!);
  expect(wavs[0][0]).not.toBe(wavs[1][0]);
  expect(wavs[0][1]).not.toBe(wavs[1][1]);
  rmSync(childOutDir, { recursive: true, force: true });
});

test("a forced worker exit waits for queued renders", async ({}, testInfo) => {
  test.setTimeout(60_000);
  const { logPath } = runChildTests(testInfo, 2000, { FORCED_EXIT_MS: "500" });
  expect(readRuns(logPath)).toHaveLength(2);
  expect(existsSync(join(childOutDir, "same-name.mp4"))).toBe(true);
  expect(readdirSync(join(childOutDir, "tmp"))).toEqual([]);
  rmSync(childOutDir, { recursive: true, force: true });
});

test("preset and CRF are configurable", () => {
  const command = buildFfmpegCommand("v.webm", "a.wav", "s.srt", "c.txt", "o.mp4", [], { preset: "slow", crf: 18 });
  expect(command).toContain("-c:v libx264 -preset slow -crf 18");
});
