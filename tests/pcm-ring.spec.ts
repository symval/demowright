/** PcmRing must keep exactly the bytes that concatenating every chunk would. */
import { test, expect } from "@playwright/test";
import { PcmRing } from "../src/pcm-ring.js";

/** Reference: join the whole recording on every chunk, then trim whole frames. */
function concatAndTrim(chunks: Buffer[], maxBytes: number): Buffer {
  let ring: Buffer = Buffer.alloc(0);
  for (const chunk of chunks) {
    ring = Buffer.concat([ring, chunk]);
    if (ring.length > maxBytes) {
      const excess = ring.length - maxBytes;
      ring = ring.subarray(excess - (excess % 4));
    }
  }
  return ring;
}

const cases: [string, number[], number][] = [
  ["below the limit", [5, 3, 0, 7], 100],
  ["exactly the limit", [40, 60], 100],
  ["odd chunk sizes", [1, 2, 3, 5, 7, 11, 13], 100],
  ["one chunk larger than the limit", [7, 1003, 2], 100],
  ["a limit that isn't a whole number of frames", [9, 4, 6], 103],
];

for (const [name, sizes, maxBytes] of cases) {
  test(`keeps the newest whole frames: ${name}`, () => {
    let value = 0;
    // Enough chunks to go through several compactions
    const chunks = Array.from({ length: (name === "below the limit" ? 0 : 4000) + sizes.length }, (_, i) =>
      Buffer.from(Array.from({ length: sizes[i % sizes.length] }, () => value++ % 251)));
    const ring = new PcmRing(maxBytes);
    for (const chunk of chunks) ring.push(chunk);
    expect(ring.totalBytes).toBe(value);
    expect(ring.toBuffer().equals(concatAndTrim(chunks, maxBytes))).toBe(true);
  });
}

test("a push costs the same however long the recording is", () => {
  const ring = new PcmRing(50_000_000);
  const originalConcat = Buffer.concat;
  let concats = 0;
  Buffer.concat = ((...args: Parameters<typeof originalConcat>) => { concats++; return originalConcat(...args); }) as typeof originalConcat;
  try {
    for (let i = 0; i < 1000; i++) ring.push(Buffer.alloc(4096));
    expect(concats).toBe(0);
    expect(ring.toBuffer()).toHaveLength(4096 * 1000);
  } finally {
    Buffer.concat = originalConcat;
  }
});
