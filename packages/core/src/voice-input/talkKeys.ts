/**
 * What holding and letting go of the talk keys means, beyond opening and closing the microphone.
 *
 * Why: holding the keys for `HOLD_TO_LOCK_MS` locks hands-free (whether the person is speaking or
 * silent while holding), while letting go earlier keeps that press push-to-talk and closes the
 * microphone. A person mid-sentence when releasing does not notice; for `UNHEARD_WATCH_MS` after a
 * release the engine still reports that someone is talking (never what), and one report becomes one
 * hint. The voice's own reply could be heard as speech, so nothing counts while it is audible.
 * How it fits: `hostCommands` calls `pressed` and `released` around the capture gate, and the engine's
 * `speech_start` arrives as `heardSpeech`. The host publishes `arming` in its snapshot.
 */

import type { VoiceHostState } from './hostTypes.js';

export const HOLD_TO_LOCK_MS = 10_000;
export const UNHEARD_WATCH_MS = 3_000;

export interface TalkKeyPorts {
  applyCaptureGate(): void;
  /** Ask the engine to report speech while muted, or to stop. */
  watchSpeech(on: boolean): void;
  unheard(): void;
  publish(): void;
}

export class TalkKeys {
  private arming: ReturnType<typeof setTimeout> | null = null;
  private watching: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly state: Pick<VoiceHostState, 'pttHeld' | 'voiceMuted' | 'handsfreeLocked' | 'liveInput' | 'liveSpeaking'>,
    private readonly ports: TalkKeyPorts,
    private readonly lockMs = HOLD_TO_LOCK_MS,
    private readonly watchMs = UNHEARD_WATCH_MS,
  ) {}

  /** Held while the lock countdown is running, so continuing to hold will lock hands-free. */
  get isArming(): boolean {
    return this.arming !== null;
  }

  /** Call before the gate opens, so the snapshot it publishes already says `arming`. */
  pressed(): void {
    this.stopWatching();
    this.disarm();
    if (this.state.voiceMuted || this.state.handsfreeLocked) return;
    this.arming = setTimeout(() => {
      this.arming = null;
      this.lock();
    }, this.lockMs);
    this.arming.unref?.();
  }

  /** Call after the gate closed. Only a spoken call that is now deaf is watched. */
  released(): void {
    this.disarm();
    if (this.state.voiceMuted || this.state.handsfreeLocked || this.state.liveInput === null) return;
    this.stopWatching();
    this.ports.watchSpeech(true);
    this.watching = setTimeout(() => this.stopWatching(), this.watchMs);
    this.watching.unref?.();
  }

  heardSpeech(): void {
    if (this.state.liveSpeaking || this.watching === null) return;
    this.stopWatching();
    this.ports.unheard();
  }

  /** The call ended, was muted, or the host is going away: nothing pending may fire. */
  reset(): void {
    this.disarm();
    this.stopWatching();
  }

  /** The held turn continues hands-free: the microphone stays open after the keys are let go. */
  private lock(): void {
    this.state.pttHeld = false;
    this.state.handsfreeLocked = true;
    this.state.liveInput?.micOpened(false);
    this.ports.applyCaptureGate();
  }

  private disarm(): boolean {
    if (this.arming === null) return false;
    clearTimeout(this.arming);
    this.arming = null;
    return true;
  }

  private stopWatching(): void {
    if (this.watching === null) return;
    clearTimeout(this.watching);
    this.watching = null;
    this.ports.watchSpeech(false);
  }
}
