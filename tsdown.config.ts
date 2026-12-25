import { defineConfig } from "tsdown";

export default defineConfig({
  entry: [
    "src/index.ts",
    "src/config.ts",
    "src/helpers.ts",
    "src/auto-annotate.ts",
    "src/setup.ts",
    "src/video-script.ts",
  ],
  format: "esm",
  dts: true,
  outDir: "dist",
  clean: true,
  // Keep Playwright's types as imports. Bundled copies don't match the
  // consumer's own Playwright, which breaks matchers like toHaveTitle().
  deps: { neverBundle: [/^@playwright\//, /^playwright/] },
});
