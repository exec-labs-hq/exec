import type { AdapterEvent } from '../../adapter.js';
import type { HarnessEvent } from '../../protocol.js';

export const MAX_PENDING_PREBIND_EVENTS = 64;

export interface PendingPrebindEvent {
  eventId: string;
  event: HarnessEvent;
  runtime?: AdapterEvent['runtime'];
  bindingExit?: AdapterEvent['bindingExit'];
}

/**
 * A native child can publish before Harness Host commits its binding. Preserve
 * a bounded recent tail so an early process exit remains observable without
 * allowing a noisy child to retain an unbounded startup backlog.
 */
export function queuePendingPrebindEvent(
  pending: PendingPrebindEvent[],
  event: PendingPrebindEvent,
): void {
  if (pending.length >= MAX_PENDING_PREBIND_EVENTS) {
    const disposable = pending.findIndex(({ event: queued }) =>
      queued.kind === 'message_delta'
      || queued.kind === 'reasoning_delta'
      || queued.kind === 'phase_changed'
      || queued.kind === 'commands_changed'
      || queued.kind === 'models_changed'
      || queued.kind === 'usage');
    pending.splice(disposable >= 0 ? disposable : 0, 1);
  }
  pending.push(event);
}
