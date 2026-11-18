/**
 * Lazy dictation (`EXEC_OPT_LAZY_DICTATION=1`): the realtime socket is dialed when the person first
 * dictates, not when a chat is bound.
 *
 * The first microphone frame is the authorization: the engine only ships frames while capture is
 * open. Frames that arrive while credentials and the socket are still coming up are held in a
 * bounded buffer, then delivered once and in order on readiness. A timeout or an overflow fails
 * visibly (the person can retry); audio is never dropped silently or allowed to grow unbounded.
 * Mute, a chat switch and sign-out wipe whatever is held.
 */

import { REALTIME_SAMPLE_RATE } from '../voice/realtime/sessionConfig.js';
import type { AudioSubstrate } from '../voice/realtime/audioSubstrate.js';

const BYTES_PER_SAMPLE = 2; // 16-bit mono
/** Credentials plus socket must be ready within this, measured from the first authorized frame. */
export const READINESS_DEADLINE_MS = 8_000;
/** Covers every authorized frame of the readiness deadline at the configured format. */
export const MAX_BUFFERED_BYTES = (REALTIME_SAMPLE_RATE * BYTES_PER_SAMPLE * READINESS_DEADLINE_MS) / 1000;
/** A frame is at most a few tens of milliseconds, so this bounds drain work independently of bytes. */
export const MAX_BUFFERED_FRAMES = 2_000;

export type PushResult = 'held' | 'overflow';

/** Bounded, ordered holder of authorized PCM that wipes what it releases. */
export class PcmBuffer {
  private frames: Buffer[] = [];
  private bytes = 0;

  constructor(
    private readonly maxBytes = MAX_BUFFERED_BYTES,
    private readonly maxFrames = MAX_BUFFERED_FRAMES,
  ) {}

  push(pcm: Buffer): PushResult {
    if (this.bytes + pcm.length > this.maxBytes || this.frames.length >= this.maxFrames) return 'overflow';
    // The engine may reuse its read buffer, so the held frame must be a copy.
    this.frames.push(Buffer.from(pcm));
    this.bytes += pcm.length;
    return 'held';
  }

  get size(): number {
    return this.frames.length;
  }

  /** Hands every frame to `deliver` in arrival order exactly once, wiping each afterwards. */
  drain(deliver: (pcm: Buffer) => void): void {
    const frames = this.frames;
    this.frames = [];
    this.bytes = 0;
    for (const frame of frames) {
      try {
        deliver(frame);
      } finally {
        frame.fill(0);
      }
    }
  }

  /** Zero and release everything held. */
  clear(): void {
    for (const frame of this.frames) frame.fill(0);
    this.frames = [];
    this.bytes = 0;
  }
}

/** What the host needs from a dictation session, eager or lazy. */
export interface DictationSession {
  start(): Promise<void>;
  stop(): Promise<void>;
  bargeIn(): void;
  /** Wipe audio that was captured but not yet delivered (mute). */
  discardPending(): void;
  /** Suppress incoming frames while muted and restore capture eligibility on unmute. */
  setMuted?(muted: boolean): void;
}

/** The real session the lazy one dials on first use. */
export interface DialedDictation extends DictationSession {
  sendAudio(pcm: Buffer): void;
}

export interface LazyDictationDeps {
  substrate: Pick<AudioSubstrate, 'onFrame'>;
  makeSession(): DialedDictation;
  /** Visible failure; the person retries from the usual voice retry action. */
  onUnavailable(): void;
  readinessDeadlineMs?: number;
  buffer?: PcmBuffer;
  muted?: boolean;
}

type Phase = 'idle' | 'dialing' | 'live' | 'failed' | 'stopped';

export class LazyDictationSession implements DictationSession {
  private phase: Phase = 'idle';
  private muted: boolean;
  private unsubscribe: (() => void) | null = null;
  private session: DialedDictation | null = null;
  private cancelDial: (() => void) | null = null;
  private readonly buffer: PcmBuffer;
  private readonly deadlineMs: number;

  constructor(private readonly deps: LazyDictationDeps) {
    this.muted = deps.muted ?? false;
    this.buffer = deps.buffer ?? new PcmBuffer();
    this.deadlineMs = deps.readinessDeadlineMs ?? READINESS_DEADLINE_MS;
  }

  async start(): Promise<void> {
    if (this.phase !== 'idle' || this.unsubscribe) return;
    this.unsubscribe = this.deps.substrate.onFrame((pcm) => this.onFrame(pcm));
  }

  async stop(): Promise<void> {
    this.phase = 'stopped';
    this.detach();
    this.buffer.clear();
    const session = this.session;
    this.session = null;
    this.abortDial();
    await session?.stop();
  }

  bargeIn(): void {
    this.session?.bargeIn();
  }

  discardPending(): void {
    this.setMuted(true);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!muted) {
      this.session?.setMuted?.(false);
      return;
    }
    this.buffer.clear();
    if (this.phase === 'dialing') {
      this.phase = 'idle';
      const session = this.session;
      this.session = null;
      this.abortDial();
      void session?.stop().catch(() => undefined);
      return;
    }
    this.session?.discardPending();
    this.session?.setMuted?.(true);
  }

  private abortDial(): void {
    const cancel = this.cancelDial;
    this.cancelDial = null;
    cancel?.();
  }

  private detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private onFrame(pcm: Buffer): void {
    if (this.muted) return;
    if (this.phase === 'idle') {
      this.phase = 'dialing';
      void this.dial();
    }
    if (this.phase !== 'dialing') return;
    if (this.buffer.push(pcm) === 'overflow') this.fail();
  }

  private async dial(): Promise<void> {
    const session = this.deps.makeSession();
    this.session = session;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel!: () => void;
    const halted = new Promise<{ kind: 'aborted' | 'timeout' }>((resolve) => {
      cancel = () => resolve({ kind: 'aborted' });
      timer = setTimeout(() => resolve({ kind: 'timeout' }), this.deadlineMs);
    });
    this.cancelDial = cancel;
    try {
      const started = session.start().then(
        () => ({ kind: 'ready' as const }),
        () => ({ kind: 'error' as const }),
      );
      const outcome = await Promise.race([started, halted]);
      if (outcome.kind === 'aborted' || this.phase !== 'dialing' || this.session !== session) {
        await session.stop().catch(() => undefined);
        return;
      }
      if (outcome.kind === 'timeout' || outcome.kind === 'error') return this.fail();
      this.goLive(session);
    } catch {
      if (this.phase === 'dialing' && this.session === session) this.fail();
      else await session.stop().catch(() => undefined);
    } finally {
      clearTimeout(timer);
      if (this.cancelDial === cancel) this.cancelDial = null;
    }
  }

  /** Runs synchronously, so no live frame can interleave with the ordered drain. */
  private goLive(session: DialedDictation): void {
    this.phase = 'live';
    this.detach();
    session.setMuted?.(this.muted);
    this.buffer.drain((pcm) => session.sendAudio(pcm));
  }

  private fail(): void {
    if (this.phase === 'failed' || this.phase === 'stopped') return;
    this.phase = 'failed';
    this.detach();
    this.buffer.clear();
    const session = this.session;
    this.session = null;
    this.abortDial();
    void session?.stop().catch(() => undefined);
    this.deps.onUnavailable();
  }
}
