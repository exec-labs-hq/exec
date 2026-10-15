import { on } from '../../../../platform/tauri/events.js';
import { createReadinessSlot, type ReadinessSlot } from '../../runtime/readiness-slot.js';

/** The hook's one `studio://retired` registration (canonical 4.4); never the workspace owner's slot. */
export interface RetirementSlot {
  slot: ReadinessSlot;
  /** Increments on every registration and on disposal; a stale registration only unsubscribes. */
  generation: number;
  stop: (() => void) | null;
}

export const createRetirementSlot = (): RetirementSlot =>
  ({ slot: createReadinessSlot(), generation: 0, stop: null });

/**
 * Bind the retirement listener. Only mount or an explicit start calls this after a failure; there is
 * no timer and no automatic retry. The handler delivers only for the exact current registration.
 */
export function registerRetirement(owner: RetirementSlot, isDisposed: () => boolean, retire: () => void): void {
  if (owner.slot.state === 'failed') owner.slot = createReadinessSlot();
  const generation = ++owner.generation;
  const slot = owner.slot;
  slot.state = 'registering';
  const current = (): boolean => owner.generation === generation && owner.slot === slot;
  on('studio://retired', () => { if (current() && !isDisposed()) retire(); }).then(
    (stop) => {
      if (!current()) { stop(); return; }
      owner.stop = stop;
      slot.resolve();
    },
    (reason: unknown) => { if (current()) slot.reject(reason); },
  );
}

/** Disposal (unmount or StrictMode replay): invalidate callbacks, unsubscribe, and wait for a new slot. */
export function disposeRetirement(owner: RetirementSlot): void {
  owner.generation += 1;
  owner.stop?.();
  owner.stop = null;
  owner.slot = createReadinessSlot();
}
