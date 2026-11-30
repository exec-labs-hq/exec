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
  private image: string | null = null;

  constructor(private readonly limitMs: number = 4_000) {}

  push(pcm: Buffer): void {
    const limit = this.limitMs * LIVE_BYTES_PER_MS;
    this.chunks.push(pcm);
    this.bytes += pcm.length;
    while (this.bytes > limit && this.chunks.length > 1) this.bytes -= (this.chunks.shift() as Buffer).length;
  }

  /**
   * Keep the latest bounded screen image (`1` frame, `<= 64_000` base64 JPEG chars enforced at
   * protocol ingress) captured before the session finishes connecting; repeated gestures before
   * connect replace the prior frame so pre-connect memory stays strictly bounded.
   */
  setImage(base64Jpeg: string): void { this.image = base64Jpeg; }
  drainImage(): string | null { const kept = this.image; this.image = null; return kept; }
  clearImage(): void { this.image = null; }

  /** Everything kept, oldest first. The audio buffer is empty afterwards. */
  drain(): Buffer[] {
    const kept = this.chunks;
    this.chunks = [];
    this.bytes = 0;
    return kept;
  }

  clear(): void {
    this.chunks = [];
    this.bytes = 0;
    this.image = null;
  }
}
