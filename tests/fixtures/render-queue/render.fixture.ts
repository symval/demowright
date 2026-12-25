import { appendFileSync } from "node:fs";
import { test } from "@playwright/test";
import { createVideoScript } from "../../../src/video-script.js";

for (const text of ["Short.", "A noticeably longer narration."]) {
  test(text, async ({ page }) => {
    appendFileSync(process.env.TEST_LOG!, `${Date.now()}\n`);
    await page.setContent("<h1>queued render</h1>");
    await createVideoScript().segment(text, async () => {}).render(page, { baseName: "same-name" });
  });
}

// Playwright before 1.45 starts such a timer when it stops a worker
if (process.env.FORCED_EXIT_MS) {
  test.afterAll(() => { setTimeout(() => process.exit(0), Number(process.env.FORCED_EXIT_MS)); });
}
