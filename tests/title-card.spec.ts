import { test, expect } from "@playwright/test";
import { showTitleCard, hideTitleCard } from "../src/index.js";

test("card covers navigation before slow resources load and stays hidden after cleanup", async ({ page }) => {
  let finishImage!: () => void;
  const image = new Promise<void>((resolve) => { finishImage = resolve; });
  await page.route("https://card.test/**", async (route) => {
    if (route.request().url().endsWith("slow.png")) {
      await image;
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({ contentType: "text/html", body: '<h1>Setup</h1><img src="/slow.png">' });
    }
  });
  await showTitleCard(page, "Loading", { subtitle: "Please wait" });
  const card = page.locator("#qa-vs-card-persistent");
  // No polling: the awaited API completes injection on a responsive page.
  expect(await card.textContent()).toBe("LoadingPlease wait");
  try {
    await page.goto("https://card.test/first", { waitUntil: "domcontentloaded" });
    await expect(card).toBeVisible();
    expect(await page.evaluate(() => document.readyState)).not.toBe("complete");
    await showTitleCard(page, "Updated");
    expect(await card.textContent()).toBe("Updated");
    await hideTitleCard(page);
    expect(await card.count()).toBe(0);
  } finally {
    finishImage();
  }
  await page.route("https://other.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Other origin</h1>" }));
  await page.goto("https://other.test/");
  expect(await card.count()).toBe(0);
  await showTitleCard(page, "Again");
  expect(await card.textContent()).toBe("Again");
  await page.close();
  await hideTitleCard(page);
});

test("show and hide return on a blocked page", async ({ page }) => {
  await page.evaluate(() => {
    setTimeout(() => { const until = Date.now() + 4000; while (Date.now() < until) {} }, 0);
  });
  const start = Date.now();
  await showTitleCard(page, "Updated");
  await hideTitleCard(page);
  expect(Date.now() - start).toBeLessThan(3500);
});
