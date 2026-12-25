/** Puts stand-in command line tools on PATH, so tests don't need the real ones. */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Write Node scripts as executables into `dir` and return a PATH that finds them first. */
export function fakeBin(dir: string, tools: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, source] of Object.entries(tools)) {
    const file = join(dir, name);
    writeFileSync(`${file}.cjs`, source);
    writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "$0.cjs" "$@"\n`);
    chmodSync(file, 0o755);
  }
  return `${dir}${delimiter}${process.env.PATH}`;
}

export type FfmpegRun = { args: string[]; inputs: Record<string, number>; start: number; end: number };

/**
 * ffmpeg stand-in that takes `delayMs`, writes its output file and logs every
 * run. It fails like ffmpeg does when an input file is missing.
 */
export function fakeFfmpeg(logPath: string, delayMs: number): Record<string, string> {
  return {
    ffmpeg: `
      const fs = require("node:fs");
      const start = Date.now(), args = process.argv.slice(2), inputs = {};
      args.forEach((arg, i) => { if (args[i - 1] === "-i") inputs[arg] = fs.statSync(arg).size; });
      setTimeout(() => {
        for (const file of Object.keys(inputs)) if (fs.statSync(file).size !== inputs[file]) process.exit(1);
        fs.writeFileSync(args.at(-1), "mp4");
        fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, inputs, start, end: Date.now() }) + "\\n");
      }, ${delayMs});`,
    ffprobe: `console.log("60");`,
  };
}

export function readRuns(logPath: string): FfmpegRun[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf-8").trim().split("\n").map((line) => JSON.parse(line));
}
