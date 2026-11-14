/**
 * What the person hears, and when: playing the voice, knowing whether it is speaking, and giving the
 * floor to the person the moment they take it.
 *
 * Why: the service has no interrupt message. It notices the person speaking over it after about a
 * second and stops by itself, and until then it keeps sending the old reply. Playing that tail
 * lands on the person as stray fragments. So the rule is simple: while the person has the floor (the
 * key is held, or speech was detected) nothing is played, the voice already queued is flushed at
 * once, and the tail is kept out for a short grace after they finish. "Speaking" follows what was
 * sent to the speakers and what was loud, never what merely arrived.
 * How it fits: `LiveVoiceInput` owns one, feeds it the service's audio, and tells it when the person
 * starts and stops. The speakers and the narrator are ports, so every rule here tests without either.
 *
 * Plain English: when you talk, Exec stops, stays stopped while you talk, and only then answers.
 */

import type { AudioSubstrate } from '../realtime/audioSubstrate.js';
import { Hush } from './Hush.js';
import { rms } from './level.js';
import { PcmPlayout } from './PcmPlayout.js';

export interface PlaybackDeps {
  substrate: Pick<AudioSubstrate, 'play' | 'flush'>;
  /** The voice became audible or went quiet. */
  onSpeaking(speaking: boolean): void;
  /** The voice's loudness changes and the person speaking over it, for lesson lines. */
  lines: { voiceStarted(): void; voiceStopped(): void; interrupted(): void };
  /** Something happened: push the hang-up back. */
  touch(): void;
  /** The person finished, a reply finished, or a requested reply never started: reconsider waiting speech. */
  onOpen(): void;
  floorGraceMs?: number;
  lineEndQuietMs?: number;
  /** Voice held back until this much is in hand (capped at 1000). 0 plays every packet at once. */
  playoutBufferMs?: number;
  /** Monotonic clock in ms for the reserve; a test supplies its own. */
  playoutNow?: () => number;
}

const LOUD_RMS = 300;
const SPEAKING_HOLD_MS = 600;
/**
 * A lesson line is over after this much quiet. Measured on the real service: the voice pauses for up
 * to 1.1 s inside one sentence (at commas), so a shorter quiet ends a line that is still being said,
 * and its remaining words are then taken for the next line.
 */
export const LINE_END_QUIET_MS = 1_500;
/** Stale audio from an interrupted reply is dropped for this long from the moment of interruption. */
export const FLOOR_GRACE_MS = 600;
const MAX_AUDIBLE_MARKERS = 256;
/** Match the narrator's bounded wait for requested speech to become audible. */
const REPLY_START_WAIT_MS = 8_000;

export class Playback {
  private floorTaken = false;
  private interruptedVoice = false;
  private dropUntil = 0;
  private audible = false;
  private hold: ReturnType<typeof setTimeout> | null = null;
  private lineEnd: ReturnType<typeof setTimeout> | null = null;
  private opening: ReturnType<typeof setTimeout> | null = null;
  private readonly playout: PcmPlayout;
  private playoutTimer: ReturnType<typeof setTimeout> | null = null;
  private outgoing: Buffer[] = [];
  private draining = false;
  private queuedUntil = 0;
  private audibleAt: number[] = [];
  private audibleTimer: ReturnType<typeof setTimeout> | null = null;
  private expected: ReturnType<typeof setTimeout> | null = null;
  private expectedToken = 0;
  /** Silent PCM also owns a native segment, which must be retired exactly once. */
  private ownsOutput = false;
  private readonly hushed = new Hush(() => this.deps.onOpen(), () => this.deps.lineEndQuietMs ?? LINE_END_QUIET_MS);

  constructor(private readonly deps: PlaybackDeps) {
    this.playout = new PcmPlayout(deps.playoutBufferMs);
  }

  get speaking(): boolean {
    return this.audible;
  }
  get silenced(): boolean { return this.hushed.active; }

  /** The speaking badge may rest during a pause; the reply still owns the voice until its quiet boundary. */
  get responding(): boolean { return this.lineEnd !== null || this.expected !== null; }

  /** Reserve the next reply before requesting it, so another caller cannot speak over its first packet. */
  expectVoice(): number {
    this.cancelExpected();
    this.expected = setTimeout(() => { this.expected = null; this.deps.onOpen(); }, REPLY_START_WAIT_MS);
    return ++this.expectedToken;
  }

  /** The service refused the request behind reserve `token`: release it unless a later request owns the reserve now. */
  abandonExpected(token: number): void {
    if (this.expected === null || token !== this.expectedToken) return;
    this.cancelExpected();
    this.deps.onOpen();
  }

  /** Reserved reply audio must finish before a new lesson claims the voice. */
  get pending(): boolean {
    return this.audibleAt.length > 0 || this.playout.held.some((pcm) => rms(pcm) >= LOUD_RMS)
      || this.outgoing.some((pcm) => rms(pcm) >= LOUD_RMS);
  }

  /** True when what the voice says will be heard: the person is not talking over it and stale tail has passed. */
  get open(): boolean {
    return !this.floorTaken && this.clock() >= this.dropUntil && !this.hushed.active;
  }

  /** One chunk of the service's audio. Silence is played too, so the stream stays gapless. */
  voice(pcm: Buffer): void {
    if (this.hushed.active) {
      if (rms(pcm) >= LOUD_RMS) this.hushed.extend();
      return;
    }
    if (!this.open) return;
    // Once loud PCM is in hand, the buffer/queued markers and final quiet period own the reply.
    if (rms(pcm) >= LOUD_RMS) this.cancelExpected();
    this.outgoing.push(...this.playout.push(pcm, this.clock()));
    this.armPlayout();
    this.drain();
  }

  private clock(): number {
    return this.deps.playoutNow ? this.deps.playoutNow() : performance.now();
  }

  /** A short reply may never fill the reserve: play it after the wait rather than strand it. */
  private armPlayout(): void {
    if (this.playoutTimer) clearTimeout(this.playoutTimer);
    this.playoutTimer = null;
    const wait = this.playout.waitMs(this.clock());
    if (wait === null) return;
    this.playoutTimer = setTimeout(() => {
      this.playoutTimer = null;
      this.outgoing.push(...this.playout.release());
      this.drain();
    }, wait);
  }

  /** Plays released packets in order; a packet arriving from inside a callback waits its turn. */
  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.outgoing.length > 0 && this.open) this.play(this.outgoing.shift()!);
    } finally {
      this.draining = false;
    }
  }

  private resetPlayout(): void {
    this.ownsOutput = false;
    this.playout.reset();
    this.outgoing = [];
    if (this.playoutTimer) clearTimeout(this.playoutTimer);
    this.playoutTimer = null;
    this.queuedUntil = 0;
    this.audibleAt = [];
    if (this.audibleTimer) clearTimeout(this.audibleTimer);
    this.audibleTimer = null;
  }

  private play(pcm: Buffer): void {
    const now = this.clock();
    const buffered = Number.isFinite(this.deps.playoutBufferMs) && (this.deps.playoutBufferMs ?? 0) > 0;
    const heardAt = buffered ? Math.max(now, this.queuedUntil) : now;
    this.queuedUntil = heardAt + pcm.length / 48; // 24 kHz PCM16 mono.
    this.ownsOutput = true;
    this.deps.substrate.play(pcm);
    if (rms(pcm) < LOUD_RMS) return;
    if (heardAt <= this.clock() && this.audibleAt.length === 0) {
      this.reportLoud(heardAt);
      return;
    }
    // Coalesce only excessive UI markers; the PCM itself is always delivered unchanged.
    if (this.audibleAt.length === MAX_AUDIBLE_MARKERS) this.audibleAt[MAX_AUDIBLE_MARKERS - 1] = heardAt;
    else this.audibleAt.push(heardAt);
    this.armAudibility();
  }

  private armAudibility(): void {
    if (this.audibleTimer !== null || this.audibleAt.length === 0) return;
    this.audibleTimer = setTimeout(() => {
      this.audibleTimer = null;
      while (this.audibleAt.length > 0 && this.audibleAt[0]! <= this.clock()) {
        const heardAt = this.audibleAt.shift()!;
        if (this.open) this.reportLoud(heardAt);
      }
      this.armAudibility();
    }, Math.max(0, this.audibleAt[0]! - this.clock()));
  }

  /** UI and lesson cues follow the estimated playhead, including queued silence. */
  private reportLoud(heardAt: number): void {
    this.setSpeaking(true);
    if (!this.open) return;
    this.deps.lines.voiceStarted();
    if (!this.open) return;
    if (this.hold) clearTimeout(this.hold);
    this.hold = setTimeout(() => this.setSpeaking(false), Math.max(0, heardAt + SPEAKING_HOLD_MS - this.clock()));
    if (this.lineEnd) clearTimeout(this.lineEnd);
    this.lineEnd = setTimeout(() => {
      this.lineEnd = null;
      this.deps.lines.voiceStopped();
      this.deps.onOpen();
    }, Math.max(0, heardAt + (this.deps.lineEndQuietMs ?? LINE_END_QUIET_MS) - this.clock()));
  }

  /** Stop output; cancelled lessons wait for a new turn because service pauses do not end queued speech. */
  hush(untilTurn = false): void {
    this.silence();
    this.hushed.extend(untilTurn);
  }

  /** Cut off an active reply now and drop its in-flight tail briefly, then re-open automatically. */
  interrupt(): void {
    this.takeFloor();
    this.releaseFloor();
  }

  /** The person has the floor: stop the voice now and keep stale audio from playing over them. */
  takeFloor(): void {
    const hadOutput = this.ownsOutput;
    this.interruptedVoice = this.interruptedVoice || this.audible || this.pending || this.hushed.waitingForTurn;
    this.hushed.clear();
    this.floorTaken = true;
    this.resetPlayout();
    this.cancelExpected();
    this.cancelOpening();
    this.cancelLineEnd();
    this.deps.lines.interrupted();
    if (hadOutput) this.deps.substrate.flush();
    this.setSpeaking(false);
  }

  /** The person finished. Opens immediately unless an active reply was interrupted and needs tail grace. */
  releaseFloor(): void {
    this.floorTaken = false;
    const interrupted = this.interruptedVoice;
    this.interruptedVoice = false;
    if (!interrupted) {
      if (this.clock() >= this.dropUntil) {
        this.dropUntil = 0;
        this.cancelOpening();
        this.deps.onOpen();
      }
      return;
    }
    const grace = this.deps.floorGraceMs ?? FLOOR_GRACE_MS;
    this.dropUntil = this.clock() + grace;
    this.cancelOpening();
    this.opening = setTimeout(() => {
      this.opening = null;
      this.deps.onOpen();
    }, grace);
  }

  /** The call is over: nothing is speaking any more. */
  silence(): void {
    const hadOutput = this.ownsOutput;
    this.interruptedVoice = false;
    this.hushed.clear();
    this.resetPlayout();
    this.cancelExpected();
    this.cancelOpening();
    this.cancelLineEnd();
    if (hadOutput) this.deps.substrate.flush();
    this.setSpeaking(false);
  }

  private cancelLineEnd(): void {
    if (this.lineEnd) clearTimeout(this.lineEnd);
    this.lineEnd = null;
  }

  private cancelExpected(): void {
    if (this.expected) clearTimeout(this.expected);
    this.expected = null;
  }

  private cancelOpening(): void {
    if (this.opening) clearTimeout(this.opening);
    this.opening = null;
  }

  private setSpeaking(speaking: boolean): void {
    if (this.audible === speaking) return;
    this.audible = speaking;
    if (!speaking && this.hold) {
      clearTimeout(this.hold);
      this.hold = null;
    }
    this.deps.onSpeaking(speaking);
    this.deps.touch();
  }
}
