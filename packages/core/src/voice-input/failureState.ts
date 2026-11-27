/**
 * Shared failure state and error classification for Voice Input Host (`main.ts`).
 *
 * Ensures that any voice or dictation failure immediately closes the hardware capture
 * gate (`exec-audiod`) and holds the error snapshot until the next explicit user action,
 * so a trailing `ptt_stop` key-up or async `onCall(false)` teardown never clobbers the error.
 */
import { classifyVoiceFailure, VOICE_DEFAULT_UNAVAILABLE } from '../voice/live/voiceErrorCopy.js';
import type { Runtime, VoiceHostState } from './hostTypes.js';

export { VOICE_DEFAULT_UNAVAILABLE };
export const VOICE_MIC_UNAVAILABLE = 'Microphone input is unavailable.';
export const DICTATION_MIC_UNAVAILABLE = 'Microphone input is temporarily unavailable.';

export class VoiceFailureLatch {
  private current: string | null = null;

  get active(): string | null {
    return this.current;
  }

  clear(): void {
    this.current = null;
  }

  /** Reset held/locked capture state, close hardware mic, and latch the user-facing error. */
  trip(
    error: string,
    state: VoiceHostState,
    runtime: Runtime | null,
    ops: {
      resetTalkKeys(): void;
      applyCaptureGate(active: Runtime, publish?: boolean): void;
      disposeCaptureGate(): void;
      publishSnapshot(error: string | null): void;
    },
  ): void {
    this.current = error;
    ops.resetTalkKeys();
    state.pttHeld = false;
    state.handsfreeLocked = false;
    state.liveSpeaking = false;
    state.liveThinking = false;
    if (runtime) ops.applyCaptureGate(runtime, false);
    else ops.disposeCaptureGate();
    ops.publishSnapshot(error);
  }
}

export function classifyDictationFailure(reason?: unknown): string {
  if (reason === undefined || reason === null) return VOICE_DEFAULT_UNAVAILABLE;
  return classifyVoiceFailure(reason, DICTATION_MIC_UNAVAILABLE);
}
