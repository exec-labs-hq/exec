/**
 * EngineSubstrate - the exec-audiod side of the realtime transport.
 *
 * Feature: 2026-07-27-realtime-voice-host (T8).
 * Decision: planning/decisions/2026-07-27-realtime-voice-host-seam.md, item 3.
 *
 * This is what "collapse dialogue.ts to transport" produces: exec-audiod stays a pure
 * audio substrate (device I/O, AEC, resampling, VAD gate) and this adapter maps
 * it onto the `AudioSubstrate` seam the runtime consumes. There is no
 * classifier, no sentence buffering here, and there is nothing provider-specific:
 * just four wires.
 *
 *   mic frames        -> onFrame        (uplink to the host)
 *   speech_start      -> onSpeechStart  (local barge-in trigger)
 *   downlink PCM       -> play           (24 kHz, exec-audiod resamples)
 *   barge-in           -> flush          (drop queued/playing audio now)
 *
 * Downlink playback: the model streams PCM continuously, but exec-audiod plays one
 * utterance at a time and resolves when it drains. So a single utterance is
 * held open, fed by a queue, for each speaking segment, and torn down on
 * flush. A fresh segment opens lazily on the next audio frame. This matches
 * exec-audiod's flush semantics exactly: flush drops the segment and every queued
 * chunk in one epoch, which is the sub-150ms barge-in.
 */

import { AsyncQueue } from '../../core/asyncQueue.js';
import type { AudioSubstrate } from './audioSubstrate.js';
import type { EchoMetrics, PlayFormat } from '../../protocol/engine.js';

/** The slice of EngineClient the substrate needs. EngineClient satisfies it
 * structurally; tests inject a fake with no real audio device. */
export interface EngineLike {
  onFrame(cb: (pcm: Buffer) => void): () => void;
  onEvent(cb: (ev: { kind: 'speech_start' | 'speech_end' | 'turn_end'; echo?: EchoMetrics }) => void): () => void;
  play(id: number, chunks: AsyncIterable<Buffer>, format: PlayFormat): Promise<void>;
  flush(): void;
}

const END = Symbol('end-of-segment');
type Chunk = Buffer | typeof END;

export class EngineSubstrate implements AudioSubstrate {
  private readonly engine: EngineLike;
  private readonly format: PlayFormat;
  private readonly ensureStarted: (() => Promise<boolean>) | undefined;
  private queue: AsyncQueue<Chunk> | null = null;
  private nextId = 1;
  private echoSuppressed = false;
  private readonly speechStartListeners = new Set<() => void>();
  private readonly speechEndListeners = new Set<() => void>();
  private unsubscribeEvents: (() => void) | null = null;

  constructor(engine: EngineLike, format: PlayFormat = 'pcm24k', ensureStarted?: () => Promise<boolean>) {
    this.engine = engine;
    this.format = format;
    this.ensureStarted = ensureStarted;
  }

  onFrame(cb: (pcm: Buffer) => void): () => void {
    return this.engine.onFrame(cb);
  }

  onSpeechStart(cb: () => void): () => void {
    this.speechStartListeners.add(cb);
    this.ensureEventSubscription();
    return () => {
      this.speechStartListeners.delete(cb);
      this.maybeReleaseEventSubscription();
    };
  }

  onSpeechEnd(cb: () => void): () => void {
    this.speechEndListeners.add(cb);
    this.ensureEventSubscription();
    return () => {
      this.speechEndListeners.delete(cb);
      this.maybeReleaseEventSubscription();
    };
  }

  private ensureEventSubscription(): void {
    if (this.unsubscribeEvents) return;
    this.unsubscribeEvents = this.engine.onEvent((ev) => {
      if (ev.kind === 'speech_start') {
        if (isCorrelatedSpeakerEcho(ev.echo)) { this.echoSuppressed = true; return; }
        this.echoSuppressed = false;
        for (const listener of [...this.speechStartListeners]) listener();
      } else if (ev.kind === 'speech_end') {
        if (this.echoSuppressed) { this.echoSuppressed = false; return; }
        for (const listener of [...this.speechEndListeners]) listener();
      }
    });
  }

  private maybeReleaseEventSubscription(): void {
    if (this.speechStartListeners.size > 0 || this.speechEndListeners.size > 0) return;
    this.unsubscribeEvents?.();
    this.unsubscribeEvents = null;
    this.echoSuppressed = false;
  }

  play(pcm: Buffer): void {
    if (!this.queue) this.openSegment();
    this.queue!.put(pcm);
  }

  flush(): void {
    // Barge-in: drop the device buffer immediately, then close the segment so
    // the play() promise settles. Order matters - the flush is the latency win.
    this.engine.flush();
    this.endSegment();
  }

  private openSegment(): void {
    const queue = new AsyncQueue<Chunk>();
    this.queue = queue;
    const id = this.nextId++;
    const chunks: AsyncIterable<Buffer> = {
      [Symbol.asyncIterator]: () => queue.drain(END) as AsyncIterator<Buffer>,
    };
    // Any settlement (flush rejection, engine failure, or an unexpected early
    // resolve) means this segment has no consumer. Retire it only if it is still
    // the live one, so a stale settlement cannot clear a replacement segment.
    // There is no error surface on this seam, so the cause is not reported here.
    const retire = (): void => {
      if (this.queue !== queue) return;
      queue.put(END);
      this.queue = null;
    };
    // Without a startup hook, admit playback before returning so a same-turn
    // flush can cancel it. With a startup hook, recheck ownership once ready.
    const playing = this.ensureStarted
      ? this.ensureStarted().then((ready) => {
        if (ready && this.queue === queue) return this.engine.play(id, chunks, this.format);
      })
      : this.engine.play(id, chunks, this.format);
    void playing.then(retire, retire);
  }

  private endSegment(): void {
    if (!this.queue) return;
    this.queue.put(END);
    this.queue = null;
  }
}

/** Pure speaker leakage: active playback reference, strong correlation, and post-AEC residual weaker than far-end. */
function isCorrelatedSpeakerEcho(echo: EchoMetrics | undefined): boolean {
  if (!echo) return false;
  const far = echo.far_rms ?? 0;
  const corr = echo.echo_correlation ?? 0;
  const aec = echo.aec_rms ?? 1;
  return far >= 0.02 && corr >= 0.65 && aec < far;
}
