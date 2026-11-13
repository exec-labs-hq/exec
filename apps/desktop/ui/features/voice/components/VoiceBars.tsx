import type { SessionState } from '../../../platform/tauri/event-contract.js';

export type BarsState = 'listening' | 'speaking' | 'working' | 'resting';

/** What the status mark shows for a call state. Muted rests, because nothing is being heard. */
export function barsStateFor(state: SessionState, muted: boolean): BarsState {
  if (muted) return 'resting';
  switch (state) {
    case 'listening':
    case 'ptt_capture':
    case 'ptt_arming':
    case 'handsfree_locked':
      return 'listening';
    case 'speaking':
      return 'speaking';
    case 'thinking':
    case 'acting':
    case 'background':
      return 'working';
    default:
      return 'resting';
  }
}
