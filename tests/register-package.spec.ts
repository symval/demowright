import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { test } from "@playwright/test";

test("published files apply the HUD without a src directory", async () => {
  test.setTimeout(90_000);
  const root = mkdtempSync(join(tmpdir(), "demowright-package-"));
  const pkg = join(root, "package");
  mkdirSync(pkg);
  cpSync("dist", join(pkg, "dist"), { recursive: true });
  cpSync("register.cjs", join(pkg, "register.cjs"));
  cpSync("package.json", join(pkg, "package.json"));
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");
  writeFileSync(join(root, "playwright.config.ts"), `
    import { withDemowright } from './package/dist/config.mjs';
    export default withDemowright({
      testDir: '.', testMatch: 'hud.fixture.ts', workers: 1,
      use: { browserName: 'chromium', launchOptions: { args: ['--mute-audio'] } },
    }, { actionDelay: 0, tts: false });
  `);
  writeFileSync(join(root, "hud.fixture.ts"), `
    import { test, expect } from '@playwright/test';
    test('HUD exists', async ({ page }) => {
      await page.goto('data:text/html,<h1>offline fixture</h1>');
      expect(await page.evaluate(() => typeof window.__qaHud)).toBe('object');
    });
  `);
  const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
  execFileSync(process.execPath, [cli, "test", "--config", join(root, "playwright.config.ts")], {
    cwd: root, stdio: "pipe", timeout: 75_000,
    env: { HOME: process.env.HOME, PATH: process.env.PATH, TMPDIR: tmpdir(), NODE_OPTIONS: "" },
  });
});
