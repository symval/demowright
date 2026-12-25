// Child config for tests/render-queue.spec.ts — two recorded tests in one worker.
import { defineConfig } from "@playwright/test";
import { withDemowright } from "../../../src/config.js";
import { fakeTts } from "../../support/fake-tts.js";

export default withDemowright(
  defineConfig({
    testDir: ".",
    testMatch: "*.fixture.ts",
    outputDir: "../../../test-results/render-queue-child",
    workers: 1,
    use: { browserName: "chromium", video: "on" },
  }),
  { audio: true, tts: fakeTts, actionDelay: 0, outputDir: ".demowright/render-queue-test" },
);
