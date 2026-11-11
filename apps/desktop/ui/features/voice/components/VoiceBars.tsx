import type { SessionState } from '../../../platform/tauri/event-contract.js';

export type BarsState = 'listening' | 'speaking' | 'working' | 'resting';

/** What the bars show for a call state. Muted rests, because nothing is being heard. */
export function barsStateFor(state: SessionState, muted: boolean): BarsState {
  if (muted) return 'resting';
  switch (state) {
    case 'listening':
    case 'ptt_capture':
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

/** The call's pulse: purely decorative, because the label beside it says the same in words. */
export function VoiceBars({ state }: { state: BarsState }): React.JSX.Element {
  return (
    <span className="voice-bars" data-state={state} aria-hidden="true">
      <span className="voice-bar" />
      <span className="voice-bar" />
      <span className="voice-bar" />
      <span className="voice-bar" />
      <span className="voice-bar" />
    </span>
  );
}
