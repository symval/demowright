/**
 * The published types must work with the consumer's own Playwright. Needs
 * `bun run build`, like register-package.spec.ts.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "@playwright/test";

test("a consumer with only @playwright/test type-checks", async ({}, testInfo) => {
  test.skip(testInfo.project.name !== "chromium", "runs once");
  test.setTimeout(90_000);
  const root = mkdtempSync(join(tmpdir(), "demowright-types-"));
  try {
    // Strict layout: `playwright` itself can't be resolved from the project
    const pkg = join(root, "node_modules/demowright");
    mkdirSync(join(root, "node_modules/@playwright"), { recursive: true });
    mkdirSync(pkg);
    cpSync("dist", join(pkg, "dist"), { recursive: true });
    cpSync("package.json", join(pkg, "package.json"));
    symlinkSync(realpathSync("node_modules/@playwright/test"), join(root, "node_modules/@playwright/test"), "dir");
    symlinkSync(realpathSync("node_modules/@types"), join(root, "node_modules/@types"), "dir");
    writeFileSync(join(root, "consumer.ts"), `
      import { test, expect, applyHud, type TtsProvider } from "demowright";
      import { withDemowright } from "demowright/config";
      import { defineConfig, type Page } from "@playwright/test";

      export default withDemowright(defineConfig({ workers: 1 }), { actionDelay: 0 });
      test.use({ qaHud: { cursorStyle: "dot" }, viewport: { width: 800, height: 600 } });
      test("types", async ({ page, context, qaHud }) => {
        const own: Page = page;
        const tts: TtsProvider = async (text) => Buffer.from(text);
        await applyHud(context, { ...qaHud, tts });
        await expect(own).toHaveTitle("a");
        // @ts-expect-error unknown fixture options are still rejected
        test.use({ qaHud: { cursorStyle: "none" } });
      });
    `);
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    execFileSync(process.execPath, [
      tsc, "--noEmit", "--strict", "--module", "esnext", "--moduleResolution", "bundler",
      "--target", "es2022", "--types", "node", "consumer.ts",
    ], { cwd: root, encoding: "utf-8" });
  } catch (e: any) {
    throw new Error(e.stdout || e.message);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
