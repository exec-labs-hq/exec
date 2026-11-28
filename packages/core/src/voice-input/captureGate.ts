/** Owns the privileged microphone gate; closing input never cancels the live call or its work. */
import type { EngineClient } from '../audio/engineClient.js';
import type { LiveVoiceInput } from '../voice/live/LiveVoiceInput.js';

export interface CaptureState {
  voiceMuted: boolean;
  pttHeld: boolean;
  handsfreeLocked: boolean;
  captureWasOpen: boolean;
  shuttingDown: boolean;
  /** Dictation holds the microphone open and needs every frame, whatever the call is doing. */
  dictating?: boolean;
  voiceBinding: { spokenReplies: boolean } | null;
  liveInput: Pick<LiveVoiceInput, 'micOpened' | 'micClosed'> | null;
}
type CaptureRuntime = { engine: Pick<EngineClient, 'config'>; ensureEngineStarted?: () => Promise<boolean> };
export const MAX_SPOKEN_REQUEST_MS = 180_000;

export class VoiceCaptureGate {
  private active: CaptureRuntime | null = null;
  private deadline: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private wasDictating = false;

  constructor(
    private readonly state: CaptureState,
    private readonly publish: () => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get open(): boolean { return !this.state.voiceMuted && (this.state.pttHeld || this.state.handsfreeLocked); }

  apply(active: CaptureRuntime, publish = true): void {
    this.active = active;
    if (!this.open || !this.state.voiceBinding?.spokenReplies || this.state.shuttingDown) this.dispose();
    else if (this.deadline === null) {
      this.deadline = this.now() + MAX_SPOKEN_REQUEST_MS;
      this.schedule();
    } else if (this.check()) return;
    const open = this.open;
    const dictating = this.state.dictating === true && !this.state.shuttingDown;
    if (open || dictating) void active.ensureEngineStarted?.();
    active.engine.config({ muted: !open && !dictating });
    if (dictating !== this.wasDictating) {
      this.wasDictating = dictating;
      // Without a spoken call the engine ships only detected speech; a take needs every frame.
      active.engine.config({ ship_all: dictating || this.state.voiceBinding?.spokenReplies === true });
    }
    if (open !== this.state.captureWasOpen) {
      this.state.captureWasOpen = open;
      if (open) this.state.liveInput?.micOpened(this.state.pttHeld);
      else this.state.liveInput?.micClosed();
    }
    if (publish) this.publish();
  }

  /** Also checked before each microphone frame, so a delayed timer cannot forward overdue input. */
  check(): boolean {
    if (this.deadline === null || this.now() < this.deadline) return false;
    const active = this.active;
    this.dispose();
    if (!active || this.state.shuttingDown || !this.open) return false;
    this.state.pttHeld = false;
    this.state.handsfreeLocked = false;
    this.apply(active);
    return true;
  }

  /** Authentication retirement and shutdown invalidate even an already queued timeout callback. */
  dispose(): void {
    this.generation += 1;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
  }

  private schedule(): void {
    if (this.deadline === null) return;
    const generation = this.generation;
    this.timer = setTimeout(() => {
      if (generation !== this.generation) return;
      this.timer = null;
      if (!this.check()) this.schedule();
    }, Math.max(1, Math.ceil(this.deadline - this.now())));
    this.timer.unref?.();
  }
}
