import { devLastState } from './dev-bus.js';
import type { ErrorPayload, StateChangedPayload } from './event-contract.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/** What `get_state` returns: the current board plus any sticky error. */
export interface InitialState {
  /** Latest FSM snapshot, or null if nothing has been broadcast yet. */
  state: StateChangedPayload | null;
  /** Sticky error to paint (boot failure / fatal), or null. */
  error: ErrorPayload | null;
  /** Latest engine-boundary microphone privacy state. */
  muted: boolean;
}

/**
 * Pull the current state on mount so a window can recover a native event that
 * fired before its listeners registered.
 */
export const getState = (): Promise<InitialState> =>
  isBrowserPreview
    ? Promise.resolve({ state: devLastState(), error: null, muted: false })
    : invokeFinite('get_state');
