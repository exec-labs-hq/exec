/**
 * The first words, kept while the call connects.
 *
 * Why: a call is only dialled when the person starts talking, so the first second or two is spoken
 * before there is anyone to hear it. Keeping the most recent few seconds means nothing they said
 * is lost, and bounding it means a call that never connects cannot grow without limit.
 */

import { LIVE_BYTES_PER_MS } from './protocol.js';

export class PreBuffer {
  private chunks: Buffer[] = [];
  private bytes = 0;

  constructor(private readonly limitMs: number = 4_000) {}

  push(pcm: Buffer): void {
    const limit = this.limitMs * LIVE_BYTES_PER_MS;
    this.chunks.push(pcm);
    this.bytes += pcm.length;
    while (this.bytes > limit && this.chunks.length > 1) this.bytes -= (this.chunks.shift() as Buffer).length;
  }

  /** Everything kept, oldest first. The buffer is empty afterwards. */
  drain(): Buffer[] {
    const kept = this.chunks;
    this.clear();
    return kept;
  }

  clear(): void {
    this.chunks = [];
    this.bytes = 0;
  }
}
