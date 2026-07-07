/**
 * DialogueController — the always-listening dialogue loop (PLAN Phase 6).
 *
 * One state machine (idle | capturing | working | speaking) replaces the old
 * VoiceController's tap/lock duality. The engine's mic never closes: AEC'd
 * frames arrive in EVERY state and roll into a short preroll ring, so capture
 * can start with the audio from just BEFORE its trigger. Push-to-talk (tap
 * toggles capture) and handsfree (engine speech_start/turn_end drive capture)
 * are two input policies over the same transitions — not two code paths — and
 * keypress barge-in stays as the universal fallback in both.
 * Data flow: voxd frames/events → preroll ring/capture queue → STT →
 * VoxSession.runTurn; VoxSession speech hooks → TTS chunks → engine.play.
 */

import { AsyncQueue } from '../core/asyncQueue.js';
import type { NarrationTurn } from '../core/traceLogger.js';
import type { VoxState } from '../protocol/client.js';
import { SAMPLE_RATE, type PlayFormat } from '../protocol/engine.js';
import { EngineFlushedError, type EngineEvent, type EngineInfo } from '../audio/engineClient.js';
import type { STTConnector } from './stt/STTConnector.js';
import type { TTSConnector } from './tts/TTSConnector.js';

// --- seams -------------------------------------------------------------------

/**
 * The slice of `EngineClient` the dialogue loop actually drives. Typed as an
 * interface so tests can inject an in-process fake engine — the loop's logic
 * is then testable without a voxd binary or real audio hardware.
 */
export interface DialogueEngine {
  /** True if an engine binary was found; false means keyboard-only mode. */
  readonly available: boolean;
  /** Spawn + handshake; rejects when the engine can't run (missing binary…). */
  start(): Promise<EngineInfo>;
  /** Final shutdown; the engine cannot be restarted afterwards. */
  stop(): Promise<void>;
  /** Barge-in: instantly drop queued/playing audio (in-flight plays reject). */
  flush(): void;
  /** Stream one utterance to the speakers; resolves when fully played. */
  play(id: number, chunks: AsyncIterable<Buffer>, format: PlayFormat): Promise<void>;
  /** Echo-cancelled 20 ms mic frames — they flow in every dialogue state. */
  onFrame(cb: (pcm: Buffer) => void): void;
  /** Perception events (speech_start / speech_end / turn_end). */
  onEvent(cb: (ev: EngineEvent) => void): void;
}

/**
 * The slice of `VoxSession` the dialogue loop drives: turn dispatch,
 * barge-in, and the UI state vocabulary (idle/locked/listening/thinking…).
 * VoxSession satisfies it structurally; tests use a tiny fake.
 */
export interface DialogueSession {
  /** True while a turn is running — gates dispatch and barge-in decisions. */
  readonly busy: boolean;
  /** Publish a UI state (the existing orb/theme vocabulary is preserved). */
  setState(state: VoxState): void;
  /** Publish an interim STT transcript for the composer line. */
  setPartial(partial: string): void;
  /** Surface a voice-layer failure (STT transport errors and the like). */
  setError(message: string): void;
  /** Dispatch one finalized utterance into the agent loop. */
  runTurn(text: string): Promise<void>;
  /** Barge-in: epoch++ + kernel abort + speech cancelAll inside the session. */
  interrupt(said?: string): Promise<void>;
  /** Current UI state — read to avoid clobbering an error state. */
  snapshot(): { state: VoxState };
  /** Optional latency report: ms from speak() start to the first TTS byte
   * (time-to-first-audio). The session logs the turn's first value in its
   * trace timings so the 150–300 ms budget is measured, not guessed. */
  noteTtsTtfa?(ms: number): void;
}

/**
 * The four dialogue phases. `capturing` = an STT stream is open; `working` =
 * a turn is running in the session; `speaking` = engine playback in flight.
 * Derived from live facts (never stored) so it can't drift out of sync.
 */
export type DialogueState = 'idle' | 'capturing' | 'working' | 'speaking';

/** Tunables; every field has a production default. */
export interface DialogueOptions {
  /** Engine playback encoding for TTS audio (must match the TTS output).
   * Default 'mp3' — what ElevenLabs free tier returns. */
  playFormat?: PlayFormat;
  /** How much recent audio the preroll ring keeps, in ms. Default 500. */
  prerollMs?: number;
  /** Speech sustained this long during working/speaking triggers an audio
   * barge-in; shorter bursts (coughs) are ignored. Default 300 ms. */
  bargeInSustainMs?: number;
}

// --- controller ----------------------------------------------------------------

/**
 * The one dialogue state machine. Owns capture (mic → STT → runTurn) and
 * speaking (session hooks → TTS → engine.play), and decides when user speech
 * or keys interrupt the agent. Wire-up: construct, assign `orch`, `start()`.
 */
export class DialogueController {
  /** The session this loop drives; assigned right after construction
   * (session and controller reference each other, so one side wires late). */
  orch!: DialogueSession;

  private readonly playFormat: PlayFormat;
  private readonly prerollMaxBytes: number;
  private readonly bargeInSustainMs: number;

  /** Input policy flag: handsfree lets engine events open/close capture. */
  private handsfree = false;
  private capturing = false;
  /** Bumped to orphan an in-flight capture (barge-in, unlock, shutdown). */
  private captureSerial = 0;
  private captureQueue: AsyncQueue<Buffer | null> | null = null;
  /** Ring of the most recent mic frames; seeds voice-triggered captures so
   * the user's first syllables (before the trigger fired) aren't lost. */
  private preroll: Buffer[] = [];
  private prerollBytes = 0;
  /** Active engine plays — >0 means vox is audibly speaking. */
  private speakingCount = 0;
  /** Unique per engine.play call; the engine tracks plays by this id. */
  private utteranceId = 0;
  private bargeTimer: NodeJS.Timeout | null = null;
  private audioUp = false;
  private startupError: string | null = null;
  private stopped = false;

  constructor(
    private engine: DialogueEngine,
    private stt: STTConnector,
    private tts: TTSConnector,
    options: DialogueOptions = {},
  ) {
    this.playFormat = options.playFormat ?? 'mp3';
    this.prerollMaxBytes = Math.ceil((SAMPLE_RATE * 2 * (options.prerollMs ?? 500)) / 1000);
    this.bargeInSustainMs = options.bargeInSustainMs ?? 300;
    // Registered before start(): frames/events must never race the handshake.
    this.engine.onFrame((pcm) => this.handleFrame(pcm));
    this.engine.onEvent((ev) => this.handleEngineEvent(ev));
  }

  // --- lifecycle (facade: start / stop) ---------------------------------------

  /**
   * Start the audio engine. Never throws: when the engine is missing or
   * fails its handshake, the controller degrades to keyboard-only mode and
   * `audioError` explains why (the entrypoint shows it to the user).
   */
  async start(): Promise<void> {
    if (!this.engine.available) {
      this.startupError =
        'voxd engine binary not found — build it with `cd engine && cargo build --release` ' +
        '(or set VOX_ENGINE_PATH)';
      return;
    }
    try {
      await this.engine.start();
      this.audioUp = true;
    } catch (err) {
      this.startupError = errorMessage(err);
    }
  }

  /** Tear the loop down for good: cancel capture, stop the engine. Safe to
   * call twice (the UI quit path and the entrypoint both call it). */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.disarmBargeIn();
    this.cancelCapture();
    this.handsfree = false;
    void this.engine.stop();
  }

  // --- facade state ---------------------------------------------------------

  /** True when the audio engine is up (mic + speakers usable). */
  get micAvailable(): boolean {
    return this.audioUp;
  }

  /** Why audio is unavailable (null when the engine started fine). */
  get audioError(): string | null {
    return this.startupError;
  }

  /** True while a capture (STT stream) is open. */
  get isListening(): boolean {
    return this.capturing;
  }

  /** True while handsfree mode is enabled (the old "lock" toggle). */
  get lockEnabled(): boolean {
    return this.handsfree;
  }

  /** Current dialogue phase, derived from live facts. `working` outranks
   * `speaking` because narration plays inside a running turn. */
  get state(): DialogueState {
    if (this.capturing) return 'capturing';
    if (this.orch?.busy) return 'working';
    if (this.speakingCount > 0) return 'speaking';
    return 'idle';
  }

  // --- input policy 1: push-to-talk -------------------------------------------

  /**
   * Tap-to-toggle: first tap opens capture, second finalizes and dispatches.
   * A tap while vox is working/speaking is a barge-in (which itself opens
   * capture, so "interrupt and talk" is one gesture).
   */
  onTalkKey(): void {
    if (this.handsfree) {
      // The UI routes space to stopLock() while locked; this branch is only a
      // safety net for direct callers.
      this.stopLock();
      return;
    }
    if (this.capturing) {
      this.finalizeCapture();
      return;
    }
    if (this.orch.busy || this.speakingCount > 0) {
      this.bargeIn();
      return;
    }
    // No preroll seed on a plain tap: the tap is an explicit "start now",
    // and seeding would transcribe pre-tap room chatter.
    this.openCapture(false);
  }

  // --- input policy 2: handsfree ------------------------------------------------

  /**
   * Enable handsfree: engine speech_start opens capture, turn_end finalizes
   * it, sustained speech barges in. Perception runs engine-side regardless —
   * this only switches whether the events drive the machine.
   */
  startLock(): void {
    if (this.handsfree || this.stopped) return;
    this.cancelCapture(); // a half-open PTT capture yields to the new policy
    this.handsfree = true;
    this.orch.setPartial('');
    if (!this.orch.busy) this.orch.setState('locked');
  }

  /** Disable handsfree instantly: cancels any voice-opened capture and
   * returns key control to tap-to-toggle. */
  stopLock(): void {
    if (!this.handsfree) return;
    this.handsfree = false;
    this.disarmBargeIn();
    this.cancelCapture();
    this.orch.setPartial('');
    if (!this.orch.busy) this.orch.setState('idle');
  }

  // --- barge-in (universal) -----------------------------------------------------

  /**
   * Interrupt vox and start listening: flush the engine first (silence is
   * the latency-critical part, budget <150 ms), then abort the session's
   * turn/speech, then open capture seeded with the preroll ring so speech
   * that triggered the barge-in lands in the new turn.
   */
  bargeIn(): void {
    this.disarmBargeIn();
    this.engine.flush();
    this.cancelCapture();
    // interrupt() is async but acts synchronously (epoch++, aborts, state
    // 'idle') — openCapture below then flips the state to 'listening'.
    void this.orch.interrupt('(barge-in)');
    this.openCapture(true);
  }

  // --- speaking path (session hooks) ---------------------------------------------

  /**
   * Speak one narration turn / answer chunk: TTS synthesis streams straight
   * into engine playback and resolves when the last sample actually left the
   * speakers. Abort (scheduler preemption, barge-in) flushes the engine and
   * stops pulling TTS. Wired into VoxSession's `onNarration` hook; the speech
   * scheduler serializes callers, so at most one utterance plays at a time.
   */
  async speak(nt: NarrationTurn | string, opts: { signal?: AbortSignal } = {}): Promise<void> {
    const text = typeof nt === 'string' ? nt : nt.text;
    // Keyboard-only mode skips TTS entirely — the text still reaches the
    // transcript through VoxSession, so nothing is lost, just not spoken.
    if (!text.trim() || opts.signal?.aborted || !this.audioUp || this.stopped) return;

    const id = ++this.utteranceId;
    async function* one(): AsyncIterator<string> {
      yield text;
    }
    const chunks = this.tts.synthesizeStream(one());
    // Abort = barge-in for this utterance: flush kills engine-side audio
    // (rejecting our play), cancel stops the TTS request mid-stream.
    const onAbort = () => {
      this.engine.flush();
      void this.tts.cancel();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    this.speakingCount += 1;
    const t0 = performance.now();
    try {
      // Pre-pull the first chunk: a keyless/failed TTS yields nothing, and
      // skipping play entirely keeps empty utterances away from the engine
      // (an empty MP3 stream is a decode error there, not silence).
      const first = await chunks.next();
      if (first.done) return;
      // First synthesized byte in hand = time-to-first-audio for this line.
      this.orch.noteTtsTtfa?.(performance.now() - t0);
      await this.engine.play(id, prepend(first.value, chunks), this.playFormat);
    } catch (err) {
      // Flushed = an intentional barge-in, not a failure; anything else
      // propagates (the speech scheduler treats speech as best-effort).
      if (!(err instanceof EngineFlushedError)) throw err;
    } finally {
      this.speakingCount -= 1;
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Voice-gated approval (§8.2): speak the confirmation question. VoxSession
   * schedules this at `permission` priority; it rides the same play path so
   * barge-in silences it like any other speech. */
  async speakPermission(action: string, command: string): Promise<void> {
    await this.speak(`I'm about to run a destructive ${action}: ${command}. Confirm?`);
  }

  // --- engine events (perception → policy) ---------------------------------------

  private handleEngineEvent(ev: EngineEvent): void {
    if (this.stopped) return;
    switch (ev.kind) {
      case 'speech_start':
        this.handleSpeechStart();
        break;
      case 'speech_end':
        // A burst that ends before the sustain window was a cough/blip, not
        // a barge-in. Capture itself ignores speech_end — pauses are allowed
        // mid-utterance; only turn_end (semantic completion) finalizes.
        this.disarmBargeIn();
        break;
      case 'turn_end':
        if (this.handsfree && this.capturing) this.finalizeCapture();
        break;
    }
  }

  private handleSpeechStart(): void {
    // PTT ignores perception: taps are the only capture authority there.
    if (!this.handsfree || this.capturing) return;
    if (this.orch.busy || this.speakingCount > 0) {
      // Vox is talking/working: require sustained speech before interrupting.
      this.armBargeIn();
      return;
    }
    // Idle: the user just started talking — capture, seeded with the ring so
    // the syllables spoken before the detector fired are included.
    this.openCapture(true);
  }

  private armBargeIn(): void {
    if (this.bargeTimer !== null) return;
    this.bargeTimer = setTimeout(() => {
      this.bargeTimer = null;
      // Re-check: vox may have finished while we waited for the sustain.
      if (this.orch.busy || this.speakingCount > 0) this.bargeIn();
      else if (!this.capturing) this.openCapture(true);
    }, this.bargeInSustainMs);
  }

  private disarmBargeIn(): void {
    if (this.bargeTimer !== null) {
      clearTimeout(this.bargeTimer);
      this.bargeTimer = null;
    }
  }

  // --- capture (mic → STT → turn) --------------------------------------------------

  private handleFrame(pcm: Buffer): void {
    this.pushPreroll(pcm);
    if (this.capturing) this.captureQueue?.put(pcm);
  }

  private pushPreroll(pcm: Buffer): void {
    this.preroll.push(pcm);
    this.prerollBytes += pcm.length;
    // Ring stays small (~500 ms) so a seeded capture starts near-instantly
    // and old audio can't leak into a new turn.
    while (this.prerollBytes > this.prerollMaxBytes && this.preroll.length > 1) {
      const first = this.preroll.shift();
      if (first) this.prerollBytes -= first.length;
    }
  }

  private openCapture(seedPreroll: boolean): void {
    if (this.capturing || this.stopped) return;
    this.capturing = true;
    const serial = ++this.captureSerial;
    const q = new AsyncQueue<Buffer | null>();
    this.captureQueue = q;
    if (seedPreroll) {
      for (const framePcm of this.preroll) q.put(framePcm);
    }
    this.orch.setPartial('');
    this.orch.setState('listening');
    void this.captureAndRun(serial, q);
  }

  /** Close the capture normally: STT finalizes and the transcript dispatches. */
  private finalizeCapture(): void {
    if (!this.capturing) return;
    this.capturing = false;
    this.captureQueue?.put(null); // end-of-utterance sentinel for the STT stream
    this.captureQueue = null;
    // Optimistic 'thinking' — an empty transcript settles back to idle/locked.
    this.orch.setState('thinking');
  }

  /** Kill the capture without dispatching (barge-in, unlock, shutdown). */
  private cancelCapture(): void {
    this.captureSerial += 1; // orphans the in-flight captureAndRun
    this.captureQueue?.put(null); // lets the STT stream end instead of leaking
    this.captureQueue = null;
    this.capturing = false;
  }

  private async captureAndRun(serial: number, q: AsyncQueue<Buffer | null>): Promise<void> {
    const text = await this.transcribeOnce(q);
    if (serial !== this.captureSerial) return; // cancelled while transcribing
    this.capturing = false;
    this.captureQueue = null;
    this.orch.setPartial('');
    if (text && !this.orch.busy) await this.orch.runTurn(text);
    // Settle the UI unless a newer capture/barge-in took over or errored.
    if (
      serial === this.captureSerial &&
      !this.orch.busy &&
      this.orch.snapshot().state !== 'error'
    ) {
      this.orch.setState(this.handsfree ? 'locked' : 'idle');
    }
  }

  private async transcribeOnce(q: AsyncQueue<Buffer | null>): Promise<string> {
    try {
      let text = '';
      const it = this.stt.transcribeStream(frames(q));
      while (true) {
        const r = await it.next();
        if (r.done) break;
        if (!r.value.isFinal) this.orch.setPartial(r.value.text);
        else text = r.value.text;
      }
      return text.trim();
    } catch (err) {
      this.orch.setError(`speech transcription failed: ${errorMessage(err)}`);
      return '';
    }
  }
}

// --- helpers -----------------------------------------------------------------

/** Drain a capture queue as an async frame stream; `null` ends the utterance. */
async function* frames(q: AsyncQueue<Buffer | null>): AsyncIterator<Buffer> {
  while (true) {
    const framePcm = await q.get();
    if (framePcm === null) return;
    yield framePcm;
  }
}

/** Re-attach a pre-pulled first chunk to the rest of a TTS stream, as the
 * AsyncIterable that `engine.play` consumes with for-await. */
async function* prepend(first: Buffer, rest: AsyncIterator<Buffer>): AsyncGenerator<Buffer> {
  yield first;
  while (true) {
    const r = await rest.next();
    if (r.done) return;
    yield r.value;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
