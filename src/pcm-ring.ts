/**
 * Keeps the newest `maxBytes` of a PCM stream, starting on a frame boundary.
 *
 * Chunks are stored as received and joined once at the end, so the cost of a
 * push doesn't grow with the length of the recording.
 */
export class PcmRing {
  private readonly maxBytes: number;
  private readonly frameBytes: number;
  private chunks: (Buffer | undefined)[] = [];
  private head = 0;
  private droppedBytes = 0;
  /** Bytes pushed so far, including those no longer kept. */
  totalBytes = 0;

  constructor(maxBytes: number, frameBytes = 4) {
    this.maxBytes = maxBytes;
    this.frameBytes = frameBytes;
  }

  /** Bytes to cut from the start of the stream — always whole frames. */
  private get excess(): number {
    const over = Math.max(0, this.totalBytes - this.maxBytes);
    return over - (over % this.frameBytes);
  }

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.totalBytes += chunk.length;
    const excess = this.excess;
    while (this.head < this.chunks.length) {
      const length = this.chunks[this.head]!.length;
      if (this.droppedBytes + length > excess) break;
      this.droppedBytes += length;
      this.chunks[this.head++] = undefined;
    }
    // Compact occasionally instead of shift()ing a very long array
    if (this.head > 1024 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  toBuffer(): Buffer {
    const kept = this.chunks.slice(this.head) as Buffer[];
    return Buffer.concat(kept).subarray(this.excess - this.droppedBytes);
  }
}
