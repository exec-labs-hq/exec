import type { LiveVoiceInput } from '../voice/live/LiveVoiceInput.js';

/** A replacement inherits an open gate even when no new capture edge occurred. */
export function activateLiveInput(
  live: Pick<LiveVoiceInput, 'start' | 'micOpened'>,
  captureOpen: boolean,
  pushToTalk: boolean,
): void {
  live.start();
  if (captureOpen) live.micOpened(pushToTalk);
}
