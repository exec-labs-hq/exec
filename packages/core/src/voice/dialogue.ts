/**
 * DialogueController — the always-listening dialogue loop (PLAN Phase 6).
 *
 * One state machine (idle | capturing | working | speaking) replaces the old
 * VoiceController's tap/lock duality. The engine's mic never closes: AEC'd
 * frames arrive in EVERY state and roll into a short preroll ring, so capture
 * can start with the audio from just BEFORE its trigger. Push-to-talk
 * (physical key down/up opens/finalizes capture) and handsfree
 * (engine speech_start/turn_end drive capture)
 * are two input policies over the same transitions — not two code paths — and
 * keypress barge-in stays as the universal fallback in both.
 * Data flow: execd frames/events → preroll ring/capture queue → STT →
 * VoxSession.runTurn; VoxSession speech hooks → TTS chunks → engine.play.
 */

import { AsyncQueue } from '../core/asyncQueue.js';
import type { NarrationTurn } from '../core/traceLogger.js';
import type { ExecState } from '../protocol/client.js';
import { SAMPLE_RATE, type PlayFormat } from '../protocol/engine.js';
import { EngineFlushedError, type EngineEvent, type EngineInfo } from '../audio/engineClient.js';
import type { STTConnector } from './stt/STTConnector.js';
import type { TTSConnector } from './tts/TTSConnector.js';

const HANDSFREE_OPEN_SPEECH_TURN_END_MAX_WAIT_MS = 700;

// --- seams -------------------------------------------------------------------

/**
 * The slice of `EngineClient` the dialogue loop actually drives. Typed as an
 * interface so tests can inject an in-process fake engine — the loop's logic
 * is then testable without a execd binary or real audio hardware.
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
  setState(state: ExecState): void;
  /** Publish an interim STT transcript for the composer line. */
  setPartial(partial: string): void;
  /** Surface a voice-layer failure (STT transport errors and the like). */
  setError(message: string): void;
  /** Dispatch one finalized utterance into the agent loop. */
  runTurn(text: string): Promise<void>;
  /** Route one finalized utterance through the live-host layer. */
  handleLiveUtterance(text: string): Promise<void>;
  /** Barge-in: epoch++ + kernel abort + speech cancelAll inside the session. */
  interrupt(said?: string): Promise<void>;
  /** Current UI state — read to avoid clobbering an error state. */
  snapshot(): { state: ExecState };
  /** Optional latency report: ms from speak() start to the first TTS byte
   * (time-to-first-audio). The session logs the turn's first value in its
   * trace timings so the 150–300 ms budget is measured, not guessed. */
  noteTtsTtfa?(ms: number): void;
  /** Optional safe-prefetch hook (feature spec T10): forwards every stable
   * non-final STT partial so the session can speculatively warm memory
   * candidates for the turn that's about to run. */
  onStablePartial?(partial: string): void;
  /** Speculative LLM kickoff: called at turn_end with the last Deepgram
   * interim so Claude starts before speech_final arrives. VoxSession fires
   * the LLM in the background and adopts it in runTurn if the final
   * transcript is close enough. Never awaited — must never affect
   * capture/dispatch timing or throw into the dialogue loop. */
  startSpeculative?(lastInterim: string): void;
}

const NO_FOCUSED_SESSION: DialogueSession = {
  busy: false,
  setState: () => {},
  setPartial: () => {},
  setError: () => {},
  runTurn: async () => {},
  handleLiveUtterance: async () => {},
  interrupt: async () => {},
  snapshot: () => ({ state: 'idle' }),
};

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
  /** Speech sustained this long during working triggers an audio
   * barge-in; shorter bursts (coughs) are ignored. Default 300 ms. */
  bargeInSustainMs?: number;
  /** While Exec is audibly speaking, candidate user speech must persist this
   * long before automatic interruption is allowed. Default 180 ms. */
  playbackBargeInSustainMs?: number;
  /** Minimum native AEC-cleaned RMS for speech-over-playback to count
   * as near-field user speech instead of weak speaker residue. Default 0.03. */
  playbackBargeInMinRms?: number;
  /** Maximum native mic↔playback correlation allowed for automatic
   * speech-over-playback interruption. Default 0.65. */
  playbackBargeInMaxEchoCorrelation?: number;
  /** Minimum fraction of a handsfree capture that must be voiced (per the
   * engine's own speech_start/speech_end events) for the window to be worth
   * transcribing. Catches a noise burst that cleared the VAD threshold long
   * enough to open capture but was mostly silence/noise by turn_end.
   * Default 0.15. */
  handsfreeVoicedRatioFloor?: number;
  /** Delay before accepting a handsfree turn_end. Native smart-turn can fire
   * too eagerly on partial phrases; this small debounce keeps capture open
   * long enough to catch the rest of the sentence. Default 400 ms. */
  handsfreeTurnEndDebounceMs?: number;
  /** Best-effort hook for every non-final STT partial (feature spec T10 "Add
   * safe voice prefetch"). Called with the SAME text as `orch.setPartial` —
   * this controller does no gating/memory work itself, it only forwards; the
   * caller (VoxSession) decides whether a partial is stable enough to prefetch
   * (`memory/prefetch.ts#shouldPrefetch`) and with which epoch/scope. Never
   * awaited, never allowed to affect capture/dispatch timing. */
  onPartialTranscript?: (partial: string) => void;
}

interface PlaybackBargeCandidate {
  timer: NodeJS.Timeout;
  frames: Buffer[];
  bytes: number;
  echo?: EngineEvent['echo'];
}

/**
 * Per-capture bookkeeping used only to decide, at close time, whether the
 * window is worth handing to STT — never to delay when capture opens or
 * closes (those stay driven purely by the key/engine trigger, unchanged).
 * Handsfree captures only ever open on a confirmed `speech_start`, so they
 * start this record already "speech seen" with the clock running; push-to-
 * talk captures start blank and only flip `sawSpeech` if a `speech_start`
 * happens to land while the key is held (VAD is listened to, not ignored,
 * for this bookkeeping — though the key alone still owns open/close timing).
 */
interface VoicePresence {
  /** True once any speech_start has been observed during this capture. */
  sawSpeech: boolean;
  /** Wall-clock ms accumulated across completed speech_start→speech_end
   * pairs seen while this capture was open. */
  voicedMs: number;
  /** Start time of a speech_start that hasn't paired with a speech_end yet
   * (still counts as voiced up to "now" when read). */
  openSpeechStartTs: number | null;
  /** Capture open time — the ratio denominator. */
  captureOpenTs: number;
}

// --- controller ----------------------------------------------------------------

/**
 * The one dialogue state machine. Owns capture (mic → STT → runTurn) and
 * speaking (session hooks → TTS → engine.play), and decides when user speech
 * or keys interrupt the agent. Wire-up: construct, assign `orch`, `start()`.
 */
export class DialogueController {
  private voiceTarget: DialogueSession = NO_FOCUSED_SESSION;
  private claimedSessionId: string | null = null;
  private audioClaimEpoch = 0;

  /** The one session receiving mic turns. Clearing focus installs a no-op
   * target, so late audio frames cannot leak into a closed conversation. */
  get orch(): DialogueSession {
    return this.voiceTarget;
  }
  set orch(target: DialogueSession | null | undefined) {
    this.voiceTarget = target ?? NO_FOCUSED_SESSION;
  }

  /** Claiming selects an audio target but never starts capture. */
  claimVoice(sessionId: string, target: DialogueSession): void {
    this.audioClaimEpoch += 1;
    this.claimedSessionId = sessionId;
    this.orch = target;
  }

  /** Discard capture and silence playback without interrupting the agent turn. */
  releaseVoice(): void {
    this.disarmBargeIn();
    this.disarmPlaybackBargeIn();
    this.disarmPendingTurnEnd();
    this.cancelCapture();
    this.handsfree = false;
    this.audioClaimEpoch += 1;
    if (this.speakingCount > 0) {
      this.engine.flush();
      void this.tts.cancel();
    }
    this.claimedSessionId = null;
    this.orch = null;
  }

  private readonly playFormat: PlayFormat;
  private readonly prerollMaxBytes: number;
  private readonly bargeInSustainMs: number;
  private readonly playbackBargeInSustainMs: number;
  private readonly playbackBargeInMinRms: number;
  private readonly playbackBargeInMaxEchoCorrelation: number;
  private readonly handsfreeVoicedRatioFloor: number;
  private readonly handsfreeTurnEndDebounceMs: number;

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
  /** Active engine plays — >0 means exec is audibly speaking. */
  private speakingCount = 0;
  /** Unique per engine.play call; the engine tracks plays by this id. */
  private utteranceId = 0;
  private bargeTimer: NodeJS.Timeout | null = null;
  private playbackBarge: PlaybackBargeCandidate | null = null;
  private pendingTurnEndTimer: NodeJS.Timeout | null = null;
  private pendingTurnEndStartedAt: number | null = null;
  private audioUp = false;
  private startupError: string | null = null;
  private stopped = false;
  /** Practice mode (onboarding): the turn runs and the agent replies in TEXT,
   * but this controller's voice is MUTED — `speak()` becomes a no-op. Tools are
   * disabled separately on the session (textOnly), so a practice utterance is
   * answered on screen with no audio and no actions. */
  private practice = false;
  /** Voice-presence record for the capture currently open, if any — reset on
   * every open, read once at close to decide whether STT is worth calling. */
  private voicePresence: VoicePresence | null = null;
  /** True once any speech_start/speech_end/turn_end has ever arrived this
   * session. Gates stay off until this is true so a session with no VAD
   * model loaded (or one that never fires) fails open exactly like the
   * engine's own gating does — never starves capture of a decision path. */
  private sawAnyVadEvent = false;
  private readonly onPartialTranscript?: (partial: string) => void;
  /** Most recent non-final STT result — the last thing Deepgram was showing
   * in the UI as the user spoke. At turn_end this is extremely close to
   * speech_final, so it is used as the speculative Claude input. Reset on
   * every new capture so stale interims from a prior turn never leak. */
  private lastInterim = '';

  constructor(
    private engine: DialogueEngine,
    private stt: STTConnector,
    private tts: TTSConnector,
    options: DialogueOptions = {},
  ) {
    this.playFormat = options.playFormat ?? 'mp3';
    this.prerollMaxBytes = Math.ceil((SAMPLE_RATE * 2 * (options.prerollMs ?? 500)) / 1000);
    this.bargeInSustainMs = options.bargeInSustainMs ?? 300;
    this.playbackBargeInSustainMs = options.playbackBargeInSustainMs ?? 180;
    this.playbackBargeInMinRms = options.playbackBargeInMinRms ?? 0.03;
    this.playbackBargeInMaxEchoCorrelation = options.playbackBargeInMaxEchoCorrelation ?? 0.65;
    this.handsfreeVoicedRatioFloor = options.handsfreeVoicedRatioFloor ?? 0.15;
    this.handsfreeTurnEndDebounceMs = options.handsfreeTurnEndDebounceMs ?? 400;
    this.onPartialTranscript = options.onPartialTranscript;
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
        'execd engine binary not found — build it with `make engine` from the repo root ' +
        '(or set EXEC_ENGINE_PATH)';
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
    this.disarmPlaybackBargeIn();
    this.disarmPendingTurnEnd();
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
   * Legacy tap-to-toggle: first tap opens capture, second finalizes and dispatches.
   * A tap while exec is working/speaking is a barge-in (which itself opens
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

  /** Physical push-to-talk key down: open capture deterministically. */
  startPushToTalk(): void {
    if (this.handsfree) return;
    if (this.capturing) return;
    if (this.orch.busy || this.speakingCount > 0) {
      this.bargeIn();
      return;
    }
    this.openCapture(false);
  }

  /** Physical push-to-talk key up: finalize exactly the capture this press opened. */
  stopPushToTalk(): void {
    if (this.handsfree) return;
    if (!this.capturing) return;
    this.finalizeCapture();
  }

  // --- input policy 2: handsfree ------------------------------------------------

  /**
   * Enable handsfree: engine speech_start opens capture while Exec is silent,
   * turn_end finalizes it, and sustained speech can interrupt non-speaking
   * work. While TTS is audible, speech_start is only a candidate: it must
   * persist briefly and pass the Rust engine's native echo metrics before it
   * may cut off playback. Weak/correlated speaker echo is ignored; explicit
   * key/tap barge-in remains instant.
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
    this.disarmPlaybackBargeIn();
    this.disarmPendingTurnEnd();
    this.cancelCapture();
    this.orch.setPartial('');
    if (!this.orch.busy) this.orch.setState('idle');
  }

  /** Toggle practice mode (onboarding). Only MUTES this controller's voice
   * (`speak()` no-ops); capture, audio levels, the FSM edges the tutorials
   * watch, the LLM turn, and the streamed answer text all still happen — the
   * reply just shows on screen instead of being spoken. Safe to flip mid-session. */
  setPractice(on: boolean): void {
    this.practice = on;
  }

  // --- barge-in (universal) -----------------------------------------------------

  /**
   * Interrupt exec and start listening: flush the engine first (silence is
   * the latency-critical part, budget <150 ms), then abort the session's
   * turn/speech, then open capture seeded with the preroll ring so speech
   * that triggered the barge-in lands in the new turn.
   */
  bargeIn(): void {
    this.performBargeIn(this.preroll);
  }

  private performBargeIn(seedFrames: readonly Buffer[]): void {
    this.disarmBargeIn();
    this.disarmPlaybackBargeIn();
    this.disarmPendingTurnEnd();
    this.engine.flush();
    this.cancelCapture();
    // interrupt() is async but acts synchronously (epoch++, aborts, state
    // 'idle') — openCapture below then flips the state to 'listening'.
    void this.orch.interrupt('(barge-in)');
    this.openCaptureWithSeed(seedFrames);
  }

  // --- speaking path (session hooks) ---------------------------------------------

  /**
   * Speak one narration turn / answer chunk: TTS synthesis streams straight
   * into engine playback and resolves when the last sample actually left the
   * speakers. Abort (scheduler preemption, barge-in) flushes the engine and
   * stops pulling TTS. Wired into VoxSession's `onNarration` hook; the speech
   * scheduler serializes callers, so at most one utterance plays at a time.
   */
  async speakFor(
    sessionId: string,
    nt: NarrationTurn | string,
    opts: { signal?: AbortSignal } = {},
  ): Promise<void> {
    if (sessionId !== this.claimedSessionId) return;
    await this.speak(nt, opts, this.audioClaimEpoch);
  }

  async speak(
    nt: NarrationTurn | string,
    opts: { signal?: AbortSignal } = {},
    claimEpoch?: number,
  ): Promise<void> {
    const text = typeof nt === 'string' ? nt : nt.text;
    // Keyboard-only mode AND onboarding practice mode skip TTS entirely — the
    // text still reaches the transcript/caption through VoxSession, so nothing
    // is lost, just not spoken.
    if (!text.trim() || opts.signal?.aborted || !this.audioUp || this.stopped || this.practice)
      return;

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
      if (first.done || (claimEpoch !== undefined && claimEpoch !== this.audioClaimEpoch)) return;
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

  // --- engine events (perception → policy) ---------------------------------------

  private handleEngineEvent(ev: EngineEvent): void {
    if (this.stopped) return;
    // The engine is demonstrably doing perception this session — safe to
    // gate STT on voice-presence data from here on (see sawAnyVadEvent doc).
    this.sawAnyVadEvent = true;
    this.updateVoicePresence(ev);
    switch (ev.kind) {
      case 'speech_start':
        this.handleSpeechStart(ev);
        break;
      case 'speech_end':
        // A burst that ends before the sustain window was a cough/blip, not
        // a barge-in. Capture itself ignores speech_end — pauses are allowed
        // mid-utterance; only turn_end (semantic completion) finalizes.
        this.disarmBargeIn();
        this.disarmPlaybackBargeIn();
        break;
      case 'turn_end':
        if (this.handsfree && this.capturing) this.scheduleHandsfreeFinalize();
        break;
    }
  }

  private handleSpeechStart(ev: EngineEvent): void {
    // PTT ignores perception: taps are the only capture authority there.
    if (!this.handsfree) return;
    if (this.capturing) {
      this.disarmPendingTurnEnd();
      return;
    }
    if (this.speakingCount > 0) {
      // Speaker-mode guard: after AEC, leftover agent voice can still trip
      // VAD. Treat speech_start as a candidate and require sustained,
      // sufficiently strong cleaned mic audio before cutting off playback.
      this.armPlaybackBargeIn(ev.echo);
      return;
    }
    if (this.orch.busy) {
      // Exec is working but not audible: require sustained speech before interrupting.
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
      // Re-check: exec may have finished while we waited for the sustain.
      if (this.orch.busy || this.speakingCount > 0) this.bargeIn();
      else if (!this.capturing) this.openCapture(true);
    }, this.bargeInSustainMs);
  }

  private armPlaybackBargeIn(echo?: EngineEvent['echo']): void {
    if (this.playbackBarge !== null) return;
    const candidate: PlaybackBargeCandidate = {
      timer: setTimeout(() => this.resolvePlaybackBargeIn(), this.playbackBargeInSustainMs),
      frames: [],
      bytes: 0,
      echo,
    };
    this.playbackBarge = candidate;
  }

  private resolvePlaybackBargeIn(): void {
    const candidate = this.playbackBarge;
    if (candidate === null) return;
    this.playbackBarge = null;
    if (!this.handsfree || this.capturing || this.stopped) return;
    if (!this.nativeMetricsAllowPlaybackBargeIn(candidate.echo)) return;
    if (this.speakingCount === 0) {
      this.openCaptureWithSeed(candidate.frames);
      return;
    }
    this.performBargeIn(candidate.frames);
  }

  private disarmPlaybackBargeIn(): void {
    if (this.playbackBarge !== null) clearTimeout(this.playbackBarge.timer);
    this.playbackBarge = null;
  }

  private nativeMetricsAllowPlaybackBargeIn(echo: EngineEvent['echo']): boolean {
    const energy = finiteNumber(echo?.aec_rms);
    const corr = finiteNumber(echo?.echo_correlation);
    const far = finiteNumber(echo?.far_rms);
    if (energy === null || corr === null || far === null) return false;
    if (energy < this.playbackBargeInMinRms) return false;
    if (far < 0.01) return true;
    // Very strong cleaned mic speech can be real double-talk even if the
    // initial event frame was correlated with playback, so only reject when
    // the cleaned signal is still in the normal echo-residue band.
    return !(
      corr >= this.playbackBargeInMaxEchoCorrelation &&
      energy < this.playbackBargeInMinRms * 2
    );
  }

  private disarmBargeIn(): void {
    if (this.bargeTimer !== null) {
      clearTimeout(this.bargeTimer);
      this.bargeTimer = null;
    }
  }

  private scheduleHandsfreeFinalize(): void {
    if (this.pendingTurnEndTimer !== null) return;
    this.pendingTurnEndStartedAt = performance.now();
    this.pendingTurnEndTimer = setTimeout(
      () => this.resolveHandsfreeFinalize(),
      this.handsfreeTurnEndDebounceMs,
    );
  }

  private resolveHandsfreeFinalize(): void {
    this.pendingTurnEndTimer = null;
    if (!this.handsfree || !this.capturing || this.stopped) {
      this.pendingTurnEndStartedAt = null;
      return;
    }

    const waitedMs =
      this.pendingTurnEndStartedAt === null ? 0 : performance.now() - this.pendingTurnEndStartedAt;
    if (
      this.voicePresence?.openSpeechStartTs !== null &&
      waitedMs < HANDSFREE_OPEN_SPEECH_TURN_END_MAX_WAIT_MS
    ) {
      this.pendingTurnEndTimer = setTimeout(
        () => this.resolveHandsfreeFinalize(),
        this.handsfreeTurnEndDebounceMs,
      );
      return;
    }

    this.pendingTurnEndStartedAt = null;
    this.finalizeCapture();
  }

  private disarmPendingTurnEnd(): void {
    if (this.pendingTurnEndTimer !== null) {
      clearTimeout(this.pendingTurnEndTimer);
      this.pendingTurnEndTimer = null;
    }
    this.pendingTurnEndStartedAt = null;
  }

  /** Update the open capture's voice-presence record from one perception
   * event. Runs for BOTH modes — PTT used to discard these events entirely;
   * now it still lets the key alone own open/close, but listens in on the
   * same VAD signal handsfree already trusts, purely for the STT gate. */
  private updateVoicePresence(ev: EngineEvent): void {
    const vp = this.voicePresence;
    if (!this.capturing || vp === null) return;
    if (ev.kind === 'speech_start') {
      vp.sawSpeech = true;
      if (vp.openSpeechStartTs === null) vp.openSpeechStartTs = performance.now();
    } else if (ev.kind === 'speech_end' && vp.openSpeechStartTs !== null) {
      vp.voicedMs += performance.now() - vp.openSpeechStartTs;
      vp.openSpeechStartTs = null;
    }
  }

  /** Gate read at the moment a capture would otherwise be handed to STT.
   * Fails OPEN (returns true) whenever there is nothing to gate on — no VAD
   * ever observed this session, or no record for this capture — so a
   * session without perception behaves exactly as before this feature. */
  private voicePresencePasses(): boolean {
    if (!this.sawAnyVadEvent) return true;
    const vp = this.voicePresence;
    if (vp === null) return true;
    if (!this.handsfree) return vp.sawSpeech;
    const elapsed = performance.now() - vp.captureOpenTs;
    if (elapsed <= 0) return true;
    const voiced =
      vp.voicedMs + (vp.openSpeechStartTs !== null ? performance.now() - vp.openSpeechStartTs : 0);
    return voiced / elapsed >= this.handsfreeVoicedRatioFloor;
  }

  // --- capture (mic → STT → turn) --------------------------------------------------

  private handleFrame(pcm: Buffer): void {
    if (this.playbackBarge !== null) this.pushPlaybackBargeFrame(pcm);
    // Do not seed future hands-free captures with frames recorded while Exec
    // is audibly speaking. Those frames are the highest-risk source of
    // residual TTS echo and should never be replayed into STT as "lead-in".
    if (this.speakingCount === 0) this.pushPreroll(pcm);
    if (this.capturing) this.captureQueue?.put(pcm);
  }

  private pushPlaybackBargeFrame(pcm: Buffer): void {
    const candidate = this.playbackBarge;
    if (candidate === null) return;
    candidate.frames.push(pcm);
    candidate.bytes += pcm.length;
    while (candidate.bytes > this.prerollMaxBytes && candidate.frames.length > 1) {
      const first = candidate.frames.shift();
      if (first) candidate.bytes -= first.length;
    }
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
    this.openCaptureWithSeed(seedPreroll ? this.preroll : []);
  }

  private openCaptureWithSeed(seedFrames: readonly Buffer[]): void {
    if (this.capturing || this.stopped) return;
    this.capturing = true;
    this.lastInterim = ''; // reset: stale interim from a prior turn must never leak
    const serial = ++this.captureSerial;
    const q = new AsyncQueue<Buffer | null>();
    this.captureQueue = q;
    for (const framePcm of seedFrames) q.put(framePcm);
    // Handsfree only ever opens off a confirmed speech_start, so this record
    // starts already "speech seen" with the clock running; PTT starts blank
    // and only earns sawSpeech if a speech_start happens to land while the
    // key is held (see updateVoicePresence/voicePresencePasses).
    const now = performance.now();
    this.voicePresence = this.handsfree
      ? { sawSpeech: true, voicedMs: 0, openSpeechStartTs: now, captureOpenTs: now }
      : { sawSpeech: false, voicedMs: 0, openSpeechStartTs: null, captureOpenTs: now };
    this.orch.setPartial('');
    this.orch.setState('listening');
    void this.captureAndRun(serial, q);
  }

  /** Close the capture normally: STT finalizes and the transcript dispatches
   * — unless this window never showed real voice presence, in which case it
   * is discarded the same way a barge-in/unlock cancel already is (orphan the
   * in-flight STT call via a serial bump so its eventual result is ignored),
   * and the UI settles straight back to idle/locked instead of 'thinking'. */
  private finalizeCapture(): void {
    if (!this.capturing) return;
    this.disarmPendingTurnEnd();
    this.capturing = false;
    if (!this.voicePresencePasses()) {
      this.captureSerial += 1; // orphans the in-flight captureAndRun/STT result
      this.captureQueue?.put(null);
      this.captureQueue = null;
      this.voicePresence = null;
      this.orch.setPartial('');
      this.orch.setState(this.handsfree ? 'locked' : 'idle');
      return;
    }
    // Fire speculative Claude before sending the STT sentinel so Claude's
    // HTTP request is in-flight while Deepgram computes speech_final.
    // lastInterim is the most recent partial shown in the UI — at this
    // point (user just stopped talking) it is extremely close to the final.
    // startSpeculative is optional on the interface; no-op when absent.
    if (this.lastInterim.trim()) {
      this.orch.startSpeculative?.(this.lastInterim);
    }
    this.captureQueue?.put(null); // end-of-utterance sentinel for the STT stream
    this.captureQueue = null;
    // Optimistic 'thinking' — an empty transcript settles back to idle/locked.
    this.orch.setState('thinking');
  }

  /** Kill the capture without dispatching (barge-in, unlock, shutdown). */
  private cancelCapture(): void {
    this.captureSerial += 1; // orphans the in-flight captureAndRun
    this.disarmPendingTurnEnd();
    this.captureQueue?.put(null); // lets the STT stream end instead of leaking
    this.captureQueue = null;
    this.capturing = false;
    this.voicePresence = null;
  }

  private async captureAndRun(serial: number, q: AsyncQueue<Buffer | null>): Promise<void> {
    const text = await this.transcribeOnce(q);
    if (serial !== this.captureSerial) return; // cancelled while transcribing
    this.capturing = false;
    this.captureQueue = null;
    this.orch.setPartial('');
    // Dispatch the turn normally — even in onboarding practice mode the agent
    // runs and replies. Practice only mutes voice (speak() no-op) and drops
    // tools (textOnly on the session), so the reply is text-only and inert.
    if (text) await this.orch.handleLiveUtterance(text);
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
        if (!r.value.isFinal) {
          // Track the latest interim: at turn_end this is the speculative
          // input sent to Claude while Deepgram computes speech_final.
          this.lastInterim = r.value.text;
          this.orch.setPartial(r.value.text);
          this.onPartialTranscript?.(r.value.text);
        } else {
          text = r.value.text;
        }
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

function finiteNumber(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
