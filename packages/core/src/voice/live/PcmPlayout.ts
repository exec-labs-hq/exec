/**
 * A small, bounded reserve in front of the speakers for the service's voice.
 *
 * Why: the service sends about 100 ms of voice per packet, but a packet is sometimes ~500 ms late.
 * Played the moment it arrives, the speakers run dry for the difference and the voice breaks
 * mid-phrase. Holding the first packets back until a little is in hand lets the speakers ride over
 * such a gap. Nothing is dropped, changed or reordered: only when playing starts is shifted.
 * How it fits: `Playback` asks `push` for what may be played now. Only startup fills a reserve:
 * once playing, a late packet resumes immediately. Rebuilding the reserve after starvation adds
 * another long gap to an already-late packet. A genuine interruption or call end resets startup.
 * There are no timers or I/O; the voice runtime owns delivery and cancellation.
 *
 * Plain English: wait until about half a second of voice is ready, then play it all and keep going.
 */

/** 24 kHz, 16-bit, mono. */
const BYTES_PER_MS = 48;
export const MAX_PLAYOUT_BUFFER_MS = 1_000;
export const MAX_PENDING_CHUNKS = 256;

export class PcmPlayout {
  private readonly bufferMs: number;
  private pending: Buffer[] = [];
  private pendingMs = 0;
  private pendingSince = 0;
  private primed = false;

  constructor(bufferMs: number | undefined) {
    this.bufferMs = Math.min(MAX_PLAYOUT_BUFFER_MS, Math.max(0, Number.isFinite(bufferMs) ? bufferMs ?? 0 : 0));
  }

  get held(): readonly Buffer[] { return this.pending; }

  /** What to play now for this packet, in order. Empty packets are skipped. */
  push(pcm: Buffer, now: number): Buffer[] {
    if (pcm.length === 0) return [];
    if (this.bufferMs === 0 || this.primed) return [pcm];
    if (this.pending.length === 0) this.pendingSince = now;
    this.pending.push(pcm);
    this.pendingMs += pcm.length / BYTES_PER_MS;
    return this.pendingMs >= this.bufferMs || this.pending.length >= MAX_PENDING_CHUNKS ? this.release() : [];
  }

  /** Milliseconds until held audio must be played even though the reserve is not full, or null. */
  waitMs(now: number): number | null {
    return this.pending.length === 0 ? null : Math.max(0, this.pendingSince + this.bufferMs - now);
  }

  /** Everything held, now. */
  release(): Buffer[] {
    const out = this.pending;
    if (out.length > 0) this.primed = true;
    this.pending = [];
    this.pendingMs = 0;
    return out;
  }

  /** The person took the floor or the call ended: forget everything held and played. */
  reset(): void {
    this.pending = [];
    this.pendingMs = 0;
    this.primed = false;
  }
}
