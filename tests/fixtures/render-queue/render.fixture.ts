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
