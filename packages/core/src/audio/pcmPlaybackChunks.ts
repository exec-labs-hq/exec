/** Normalize PCM writes and bound how far they run ahead of the device's realtime consumption. */
import type { PlayFormat } from '../protocol/engine.js';
import { playbackChunks } from './playbackChunks.js';

const BLOCK_MS = 100;
const MAX_AHEAD_MS = 700;
const PARTIAL_WAIT_MS = 10;
const READ_BATCH = 256;
const TIMEOUT = Symbol('partial-pcm-ready');

async function readBefore(pending: Promise<IteratorResult<Buffer>>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<typeof TIMEOUT>((resolve) => { timer = setTimeout(() => resolve(TIMEOUT), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A writable stdin can accept far more than the native decoder's 32 chunk slots. Use <=100ms PCM
 * blocks and <=700ms lookahead instead of relying on pipe drain. Tiny source chunks are coalesced;
 * a partial live block waits at most 10ms. Only one source read and one block are retained here.
 * `playbackChunks` owns source cancellation; a separate wake cancels paced waits without delaying flush.
 */
export async function* pcmPlaybackChunks(source: AsyncIterable<Buffer>, format: PlayFormat, terminal: Promise<void>): AsyncGenerator<Buffer> {
  const bytesPerMs = format === 'pcm24k' ? 48 : 32;
  const blockBytes = bytesPerMs * BLOCK_MS;
  const iterator = playbackChunks(source, terminal)[Symbol.asyncIterator]();
  let stopped = false;
  let wake: (() => void) | null = null;
  const stop = (): void => { stopped = true; wake?.(); };
  void terminal.then(stop, stop);
  const pause = (ms: number): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(() => { wake = null; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = null; resolve(); };
  });
  let block = Buffer.allocUnsafe(blockBytes);
  let used = 0;
  let partialUntil = 0;
  let queuedUntil = 0;
  let current: Buffer | null = null;
  let offset = 0;
  let pending: Promise<IteratorResult<Buffer>> | null = null;
  let ended = false;
  let reads = 0;

  try {
    while (!stopped) {
      if (current !== null) {
        if (used === 0) partialUntil = performance.now() + PARTIAL_WAIT_MS;
        const count = Math.min(blockBytes - used, current.length - offset);
        current.copy(block, used, offset, offset + count);
        used += count;
        offset += count;
        if (offset === current.length) current = null;
      }

      if (used === blockBytes || (used > 0 && (ended || performance.now() >= partialUntil))) {
        const packet = block.subarray(0, used);
        const duration = used / bytesPerMs;
        const wait = queuedUntil + duration - MAX_AHEAD_MS - performance.now();
        if (wait > 0) await pause(wait);
        if (stopped) return;
        queuedUntil = Math.max(queuedUntil, performance.now()) + duration;
        yield packet;
        block = Buffer.allocUnsafe(blockBytes);
        used = 0;
        continue;
      }
      if (ended) return;
      if (current !== null) continue;

      if (pending === null) {
        // Yield a real event-loop turn for a source made of many tiny synchronous chunks.
        if (++reads % READ_BATCH === 0) await pause(0);
        if (stopped) return;
        pending = Promise.resolve(iterator.next());
      }
      const next = used > 0
        ? await readBefore(pending, Math.max(0, partialUntil - performance.now()))
        : await pending;
      if (next === TIMEOUT) continue;
      pending = null;
      if (next.done) ended = true;
      else { current = next.value; offset = 0; }
    }
  } finally {
    // A producer's pending next() may need its owner to wake it after playback settles.
    if (!ended) void iterator.return(undefined).catch(() => undefined);
  }
}
