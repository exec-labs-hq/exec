/** Bound catch-up audio by elapsed time, including startup capture and turn-ending silence. */
import type { RealtimeSocket } from '../realtime/socket.js';
import { writeInputAudio } from './LiveUplink.js';
import { LIVE_BYTES_PER_MS } from './protocol.js';
import type { LiveHandlers } from './sessionTypes.js';

// The service reports at most 1.2x realtime with bursts of at most five seconds.
const BURST_BYTES = 4_000 * LIVE_BYTES_PER_MS;
const BYTES_PER_MS = 1.1 * LIVE_BYTES_PER_MS;
const MAX_QUEUED_BYTES = 2_000 * LIVE_BYTES_PER_MS;
const MAX_QUEUED_CHUNKS = 256;
const CHUNK_BYTES = 100 * LIVE_BYTES_PER_MS;
type Frame = Buffer | string | { image: string };

export class InputAudioPacer {
  private queue: Frame[] = [];
  private bytes = 0;
  private credit = BURST_BYTES;
  private updatedAt = performance.now();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly socket: () => RealtimeSocket | null,
    private readonly onFailure: NonNullable<LiveHandlers['onError']>,
  ) {}

  /** True accepts the whole buffer; overflow refuses it before sending any part of it. */
  push(pcm: Buffer): boolean {
    if (this.closed) return false;
    this.refill();
    if (!this.accepts(pcm.length)) return false;
    for (let offset = 0; offset < pcm.length; offset += CHUNK_BYTES) {
      // Retained input must not change if its caller reuses or modifies the capture buffer.
      this.queue.push(Buffer.from(pcm.subarray(offset, offset + CHUNK_BYTES)));
    }
    this.bytes += pcm.length;
    return this.drain(false);
  }

  /** Keep mute/unmute behind prior audio and ahead of the following turn's audio. */
  control(frame: string): void {
    if (this.closed) return;
    if (this.queue.length === MAX_QUEUED_CHUNKS) { this.fail(true); return; }
    this.queue.push(frame);
    this.drain(true);
  }

  /** Queue an optional image in order with prior audio; drop it rather than fail the call. */
  image(frame: string): void {
    if (this.closed || this.queue.length >= MAX_QUEUED_CHUNKS) return;
    this.queue.push({ image: frame });
    this.drain(true);
  }

  cancel(): void {
    this.closed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.bytes = 0;
  }

  private refill(): void {
    const now = performance.now();
    this.credit = Math.min(BURST_BYTES, this.credit + Math.max(0, now - this.updatedAt) * BYTES_PER_MS);
    this.updatedAt = now;
  }

  private accepts(length: number): boolean {
    if (this.bytes + length > this.credit + MAX_QUEUED_BYTES) return false;
    const sizes = this.queue.map(frame => Buffer.isBuffer(frame) ? frame.length : 0);
    for (let left = length; left > 0; left -= CHUNK_BYTES) sizes.push(Math.min(left, CHUNK_BYTES));
    let credit = this.credit;
    let bytes = this.bytes + length;
    let chunks = sizes.length;
    // Only complete packets can use present credit; fractional credit must not enlarge the backlog.
    for (const size of sizes) {
      if (size > credit) break;
      credit -= size;
      bytes -= size;
      chunks -= 1;
    }
    return bytes <= MAX_QUEUED_BYTES && chunks <= MAX_QUEUED_CHUNKS;
  }

  private drain(asynchronous: boolean): boolean {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.refill();
    while (this.queue.length > 0) {
      const frame = this.queue[0]!;
      if (Buffer.isBuffer(frame) && frame.length > this.credit) break;
      this.queue.shift();
      if (Buffer.isBuffer(frame)) {
        this.bytes -= frame.length;
        this.credit -= frame.length;
      }
      if (typeof frame === 'object' && !Buffer.isBuffer(frame)) this.writeImage(frame.image);
      else if (!this.write(frame)) return this.fail(asynchronous);
      if (this.closed) return false;
    }
    const head = this.queue[0];
    if (Buffer.isBuffer(head)) {
      const wait = Math.ceil((head.length - this.credit) / BYTES_PER_MS);
      this.timer = setTimeout(() => { this.timer = null; this.drain(true); }, wait);
    }
    return true;
  }

  private write(frame: Buffer | string): boolean {
    if (typeof frame !== 'string') return writeInputAudio(this.socket(), frame);
    const socket = this.socket();
    if (!socket) return false;
    try { socket.send(frame); return true; } catch { return false; }
  }

  private writeImage(frame: string): void {
    const socket = this.socket();
    if (!socket) return;
    try { socket.send(frame); } catch { return; }
  }

  private fail(asynchronous: boolean): false {
    this.cancel();
    if (asynchronous) this.onFailure({
      code: 'input_audio_backpressure', message: 'Voice input could not keep up. Please try again.', fatal: true,
    });
    return false;
  }
}
