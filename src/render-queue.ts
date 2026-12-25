/**
 * Background render queue — runs ffmpeg without blocking the worker.
 *
 * Renders run one at a time so an encode never competes with another encode
 * for the CPU while the next test is being recorded. State lives on a
 * process-global because register.cjs and test code may load separate copies
 * of this module.
 */
import { execFile } from "node:child_process";
import { constants, copyFileSync, existsSync, linkSync, renameSync, unlinkSync } from "node:fs";
import { constants as osConstants, setPriority } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import type { Browser } from "@playwright/test";

export type VideoEncoding = {
  /** x264 preset, e.g. `veryfast`. */
  preset: string;
  /** x264 constant rate factor — lower is better quality and a larger file. */
  crf: number;
};

// veryfast at CRF 25 matches the picture quality of fast at CRF 28 on screen
// recordings, for about half the CPU time.
export const defaultEncoding: VideoEncoding = { preset: "veryfast", crf: 25 };

const g = globalThis as any;

export function setGlobalEncoding(encoding: VideoEncoding): void {
  g.__qaHudGlobal.encoding = encoding;
}

export function getGlobalEncoding(): VideoEncoding {
  return g.__qaHudGlobal?.encoding ?? defaultEncoding;
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

/** Run `task` after all renders queued before it. The result never rejects. */
export function enqueueRender(task: () => Promise<void>): Promise<void> {
  const previous: Promise<void> = g.__qaHudGlobal.renderQueue ?? Promise.resolve();
  const next = previous.then(task).catch((e: any) => {
    console.log(`[demowright] Render failed: ${e?.message ?? e}`);
  });
  g.__qaHudGlobal.renderQueue = next;
  return next;
}

/**
 * Wait until every queued video render has finished. Only needed to read an
 * MP4 while the browser is still open, e.g. in `test.afterAll()`.
 */
export async function flushRenders(): Promise<void> {
  let current: Promise<void> | undefined;
  while (g.__qaHudGlobal?.renderQueue !== current) {
    current = g.__qaHudGlobal.renderQueue;
    await current;
  }
}

/**
 * Make browser.close() wait for queued renders. Playwright workers end with
 * process.exit(), so a render still running at that point would be lost.
 */
export function flushOnBrowserClose(browser: Browser): void {
  const b = browser as any;
  if (b.__qaHudFlushPatched) return;
  b.__qaHudFlushPatched = true;
  const originalClose = browser.close.bind(browser);
  b.close = async function (...args: any[]) {
    const releaseExit = holdWorkerExit();
    try {
      await originalClose(...args);
    } finally {
      await flushRenders();
      releaseExit();
    }
  };
}

const forcedExitDelayMs = 30_000;

/**
 * Playwright before 1.45 calls process.exit() 30 s after it starts to stop a
 * worker, even while browser.close() is still waiting for renders. Postpone
 * that until the returned function is called. The worker still exits at once
 * when its test runner is gone, and outside of a worker nothing changes.
 */
function holdWorkerExit(): () => void {
  const state = g.__qaHudGlobal;
  if (!state || state.exitHeld || !process.connected) return () => {};
  state.exitHeld = true;
  const exit = process.exit;
  let requested: { code?: number | string | null } | undefined;
  const heldExit = ((code?: number | string | null) => {
    if (!process.connected) exit.call(process, code);
    requested ??= { code };
  }) as typeof process.exit;
  process.exit = heldExit;
  return () => {
    state.exitHeld = false;
    if (process.exit === heldExit) process.exit = exit;
    // Normally the worker now finishes its teardown and exits by itself.
    // Keep the original safeguard in case it hangs.
    if (requested) setTimeout(() => process.exit(requested!.code), forcedExitDelayMs);
  };
}

// ---------------------------------------------------------------------------
// Files owned by a queued render
// ---------------------------------------------------------------------------

let claimCounter = 0;

function claimName(path: string, dir = dirname(path)): string {
  const ext = extname(path);
  return join(dir, `${basename(path, ext)}.render-${process.pid}-${++claimCounter}${ext}`);
}

/**
 * Move a file to a unique name, so a later test that writes the same path
 * can't change it before the render runs. Returns the new path.
 */
export function claimFile(path: string): string {
  if (!existsSync(path)) return path;
  const claimed = claimName(path);
  try {
    renameSync(path, claimed);
    return claimed;
  } catch {
    return path;
  }
}

/** Undo claimFile() unless the original name is in use again. Returns the final path. */
export function releaseFile(claimed: string, path: string): string {
  if (claimed === path || !existsSync(claimed) || existsSync(path)) return claimed;
  try {
    renameSync(claimed, path);
    return path;
  } catch {
    return claimed;
  }
}

/**
 * Link a recorded video into `dir` (copying across file systems), so it can
 * still be rendered after the test runner deletes the original.
 */
export function pinVideo(videoPath: string, dir: string): { path: string; release: () => void } {
  const pinned = claimName(videoPath, dir);
  try {
    try {
      linkSync(videoPath, pinned);
    } catch {
      copyFileSync(videoPath, pinned, constants.COPYFILE_FICLONE);
    }
  } catch {
    return { path: videoPath, release: () => {} };
  }
  return { path: pinned, release: () => { try { unlinkSync(pinned); } catch {} } };
}

// ---------------------------------------------------------------------------
// ffmpeg
// ---------------------------------------------------------------------------

/** Run a media tool and return its stdout. Rejects when it fails or is missing. */
export function runMediaTool(command: string, args: string[], background = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end();
    // Leave the CPU to the recording that may be running at the same time
    if (background && child.pid) {
      try { setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL); } catch {}
    }
  });
}

export async function probeDuration(filePath: string): Promise<number> {
  try {
    const out = await runMediaTool("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath]);
    return parseFloat(out) || 0;
  } catch {
    return 0;
  }
}
