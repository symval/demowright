/**
 * Regression test for #6: narrating without a TTS provider must warn instead
 * of silently producing a video with no narration audio.
 */
import { test, expect } from "@playwright/test";
import { applyHud } from "../src/setup.js";
import { narrate } from "../src/helpers.js";

test("warns once when narrating without a TTS provider", async ({ browser }) => {
  const context = await browser.newContext();
  const state = (globalThis as any).__qaHudGlobal;
  const previousTts = state.tts;
  const previousWarning = state.warnedNoTts;
  // Other fixtures may have registered a process-global provider. This test
  // specifically exercises a process with no provider, then restores it.
  state.tts = false;
  state.warnedNoTts = false;
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: any[]) => { warnings.push(args.join(" ")); };
  try {
    await applyHud(context, { actionDelay: 0, tts: false });
    const page = await context.newPage();
    await page.setContent("<h1>no tts</h1>");
    await narrate(page, "first");
    await narrate(page, "second");
  } finally {
    console.warn = origWarn;
    state.tts = previousTts;
    state.warnedNoTts = previousWarning;
    await context.close();
  }
  const hits = warnings.filter((w) => w.includes("no TTS provider configured"));
  expect(hits).toHaveLength(1);
});
