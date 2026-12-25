/** Creates the output directory layout shared by renders, audio and the TTS cache. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Create `outputDir/subDir` and return its path. */
export function ensureOutputDir(outputDir: string, subDir: string): string {
  const dir = join(outputDir, subDir);
  mkdirSync(dir, { recursive: true });
  // Ensure .gitignore exists so generated files aren't committed
  const gitignorePath = join(outputDir, ".gitignore");
  if (!existsSync(gitignorePath)) writeFileSync(gitignorePath, "*\n");
  return dir;
}
