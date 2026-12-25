import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  use: {
    video: "on",
    viewport: { width: 1280, height: 720 },
    launchOptions: {
      args: ["--mute-audio", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    },
  },
  projects: [
    {
      name: "firefox",
      use: { browserName: "firefox" },
    },
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
});
