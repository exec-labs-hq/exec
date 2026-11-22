/**
 * Whether the voice is thinking: a validated turn is with the service, or work it asked for is
 * still running, and nothing is audible yet.
 *
 * Why: the pill must show Listening, Thinking, Speaking from what really happened, never from a
 * label or a timer on screen. Thinking begins only when speech that carried a voice was handed to
 * the service, and ends on audible speech, the person speaking again, a failure or hang-up. The one
 * timer is a bound for a turn the service never answers, so Thinking cannot stick forever.
 * How it fits: `LiveVoiceInput` reports each real event here; this reports only changes.
 *
 * It also says when a sent question has waited in silence for `AWAITING_CUE_MS`, so the person hears
 * that it is being worked on. Once per question, and never for work that is merely still running.
 */

export const THINKING_TIMEOUT_MS = 20_000;
/**
 * Normal conversational replies arrive well inside two seconds and stay silent so talking back
 * feels like human turn-taking. Only a genuinely slow turn (network stall or heavy pre-speech tool
 * work) plays the soft awaiting pulse to confirm the turn was not dropped.
 */
export const AWAITING_CUE_MS = 2_200;
/** A forwarded frame this loud carried a voice. */
const VOICED_RMS = 700;

export class TurnActivity {
  private turnPending = false;
  private tasks = 0;
  private tools = 0;
  private audible = false;
  private personTalking = false;
  private turnVoiced = false;
  private pushToTalk = false;
  private micOpen = false;
  private vadSpeaking = false;
  private last = false;
  private utterance = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cueTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onChange: (thinking: boolean) => void,
    private readonly timeoutMs: number = THINKING_TIMEOUT_MS,
    private readonly onAwaiting: () => void = () => undefined,
    private readonly cueMs: number = AWAITING_CUE_MS,
    /** The person started or stopped holding the floor (key held, or voice detected). Not told on `reset`. */
    private readonly onPersonTalking: (talking: boolean) => void = () => undefined,
  ) {}

  /** The person is speaking now: a held push-to-talk key, or hands-free voice the detector heard. */
  get talking(): boolean { return this.personTalking; }
  get speechEpoch(): number { return this.utterance; }

  /** A turn that carried speech was handed to the service. */
  turnSubmitted(): void {
    this.turnPending = true;
    this.clearTimer();
    this.timer = setTimeout(() => this.turnEnded(), this.timeoutMs);
    this.clearCue();
    // Checked when it fires, so an answer, an interruption or the person talking on cancels it.
    this.cueTimer = setTimeout(() => {
      this.cueTimer = null;
      if (this.turnPending && !this.personTalking) this.onAwaiting();
    }, this.cueMs);
    this.refresh();
  }

  /** The service answered, refused, or the person spoke over the turn: it is no longer pending. */
  turnEnded(): void {
    this.turnPending = false;
    this.clearTimer();
    this.clearCue();
    this.refresh();
  }

  /** Model reply packets began arriving (even if buffered before speaker playout): suppress the stall chime. */
  replyArriving(): void { this.clearCue(); }

  setAudible(audible: boolean): void {
    this.audible = audible;
    if (audible) {
      this.turnPending = false;
      this.clearTimer();
      this.clearCue();
    }
    this.refresh();
  }

  /** The microphone opened for a new turn. */
  openTurn(pushToTalk: boolean): void {
    this.utterance += 1;
    this.micOpen = true;
    this.pushToTalk = pushToTalk;
    this.turnVoiced = false;
    this.syncTalking();
  }

  /** An open push-to-talk turn locked hands-free: keep its voiced state and submit if speech already ended. */
  lockHandsFree(canSubmit: boolean): void {
    this.pushToTalk = false;
    this.syncTalking();
    if (!this.vadSpeaking) this.submitIfVoiced(canSubmit);
  }

  /** The microphone closed: a turn that carried a voice is now with the service. */
  closeTurn(canSubmit: boolean): void {
    this.micOpen = false;
    this.vadSpeaking = false;
    this.syncTalking();
    this.submitIfVoiced(canSubmit);
  }

  /** A forwarded frame, by loudness. Quieter than speech is silence or room noise. */
  observe(level: number): void {
    if (level >= VOICED_RMS) {
      if (!this.turnVoiced) this.utterance += 1;
      this.turnVoiced = true;
    }
  }

  /** A turn counts as submitted only if forwarded audio carried a voice and the line has not failed. */
  submitIfVoiced(canSubmit: boolean): void {
    const voiced = this.turnVoiced && canSubmit;
    this.turnVoiced = false;
    if (voiced) this.turnSubmitted();
  }

  /** Hands-free speech detected or ended: the person is talking, which is listening, not thinking. */
  setVadSpeaking(speaking: boolean): void {
    if (speaking && !this.vadSpeaking) this.utterance += 1;
    this.vadSpeaking = speaking;
    this.syncTalking();
  }

  private syncTalking(): void {
    const talking = (this.micOpen && this.pushToTalk) || this.vadSpeaking;
    const changed = talking !== this.personTalking;
    this.personTalking = talking;
    this.refresh();
    if (changed) this.onPersonTalking(talking);
  }

  setTasks(count: number): void { this.tasks = count; this.refresh(); }
  toolStarted(): void { this.tools += 1; this.refresh(); }
  toolEnded(): void { this.tools = Math.max(0, this.tools - 1); this.refresh(); }

  /** The call is over or restarting: nothing is pending any more. */
  reset(): void {
    this.utterance += 1;
    this.turnPending = false;
    this.tasks = 0;
    this.tools = 0;
    this.audible = false;
    this.personTalking = false;
    this.turnVoiced = false;
    this.vadSpeaking = false;
    this.clearTimer();
    this.clearCue();
    this.refresh();
  }

  private refresh(): void {
    const thinking = !this.audible && !this.personTalking && (this.turnPending || this.tasks > 0 || this.tools > 0);
    if (thinking === this.last) return;
    this.last = thinking;
    this.onChange(thinking);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private clearCue(): void {
    if (this.cueTimer) clearTimeout(this.cueTimer);
    this.cueTimer = null;
  }
}
