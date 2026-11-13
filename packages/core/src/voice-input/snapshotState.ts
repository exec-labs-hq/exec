import type { VoiceInputState } from './protocol.js';

export interface SnapshotInputs {
  /** Hands-free is on: the microphone stays open until it is turned off. */
  handsfreeLocked: boolean;
  /** The push-to-talk keys are down. */
  held: boolean;
  /** Held while the lock countdown is running, so continuing to hold will lock hands-free. */
  arming: boolean;
  muted: boolean;
  /** The voice is speaking its answer. */
  speaking: boolean;
  /** A spoken call is up, whether or not anyone is talking. */
  callUp: boolean;
  /** A validated turn or its work is pending and nothing is audible yet. */
  thinking: boolean;
}

/**
 * What to tell the desktop the voice is doing.
 *
 * Order matters: a held push-to-talk key is the person listening-to-be-heard and wins. Otherwise
 * what the voice is audibly doing (speaking) or owes (thinking) shows even while the hands-free
 * microphone stays open, then hands-free listening, then a call that is merely up. Muting hides a
 * held key, because a muted microphone is not listening, but it never hides the call.
 */
export function snapshotState(input: SnapshotInputs): VoiceInputState {
  if (input.held && !input.muted) return input.arming ? 'arming' : 'listening';
  if (input.speaking) return 'speaking';
  if (input.thinking) return 'thinking';
  if (input.handsfreeLocked) return 'locked';
  return input.callUp ? 'connected' : 'idle';
}
