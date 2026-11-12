import type { SessionState } from '../../../platform/tauri/event-contract.js';

/** One or two words for what the call is doing. Muted wins because it changes what the person can do. */
export function callStateText(state: SessionState, muted: boolean): string {
  if (muted) return 'Muted';
  switch (state) {
    case 'listening':
    case 'ptt_capture':
    case 'ptt_arming':
    case 'handsfree_locked':
      return 'Listening';
    case 'on_call':
      return 'Ready';
    case 'thinking':
      return 'Working';
    case 'speaking':
      return 'Speaking';
    case 'acting':
    case 'background':
      return 'Working';
    case 'error':
      return 'Voice is off';
    case 'idle':
      return 'Ready';
  }
}
