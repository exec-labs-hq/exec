import type { SessionState } from '../../../platform/tauri/event-contract.js';

/** What the talk keys did that the call's own state cannot say. */
export interface TalkKeyCues {
  /** Hands-free is locked: the microphone is open whatever the voice is doing. */
  handsFree: boolean;
  /** The person just talked after letting go of the keys, so it was not heard. */
  unheard: boolean;
}

export interface TalkKeyLines {
  /** Replaces the call's own status word. */
  status: string | null;
  /** Replaces the destination line for a moment. */
  detail: string | null;
  /** Held in silence: a ring fills, and `KEEP_HOLDING` takes over the status after a beat. */
  arming: boolean;
  unheard: boolean;
  /** The lock shows while hands-free holds the microphone open. */
  locked: boolean;
}

export const NOT_LISTENING = 'Not listening';
export const KEEP_HOLDING = 'Keep holding to lock';

/** The lines for the talk keys. A muted call hears nothing either way, so it shows none of them. */
export function talkKeyLines(state: SessionState, muted: boolean, cues: TalkKeyCues, keys: string): TalkKeyLines {
  if (muted) return { status: null, detail: null, arming: false, unheard: false, locked: false };
  if (cues.unheard) return { status: NOT_LISTENING, detail: `Hold ${keys} to talk`, arming: false, unheard: true, locked: false };
  return { status: null, detail: null, arming: state === 'ptt_arming', unheard: false, locked: cues.handsFree };
}
