/**
 * useAppState / useAppStateWithPrev — mirror the core FSM into React.
 * Why: the FSM lives in Rust (UI holds zero logic); windows only render the
 * latest state:changed snapshot. The pill additionally needs the *previous*
 * snapshot for entry-edge detection — the lock ceremony plays once per
 * handsfree_locked ENTRY, not once per render.
 * How it fits: Rust FSM → state:changed → useCoreEvent → setState → components.
 */
import { useRef, useState } from 'react';
import type { StateChangedPayload } from '../../platform/tauri/event-contract.js';
import { useCoreEvent } from './use-core-event.js';

/** Latest FSM snapshot, or null before the first state:changed arrives
 * (windows render their resting face on null, never a guess). */
export function useAppState(): StateChangedPayload | null {
  const [state, setState] = useState<StateChangedPayload | null>(null);
  useCoreEvent('state:changed', setState);
  return state;
}

/** `current` plus the snapshot it replaced. `prev` is tracked in refs — it
 * only moves when a real state:changed lands, so an effect keyed on
 * `current?.state` sees a true transition edge
 * (`prev?.state !== current?.state`) exactly once per FSM transition;
 * unrelated re-renders can never replay the edge. */
export function useAppStateWithPrev(): {
  current: StateChangedPayload | null;
  prev: StateChangedPayload | null;
} {
  const [current, setCurrent] = useState<StateChangedPayload | null>(null);
  // Both snapshots also live in refs: the event handler must read the value
  // it is about to replace without depending on render timing.
  const currentRef = useRef<StateChangedPayload | null>(null);
  const prevRef = useRef<StateChangedPayload | null>(null);
  useCoreEvent('state:changed', (next) => {
    prevRef.current = currentRef.current;
    currentRef.current = next;
    setCurrent(next);
  });
  return { current, prev: prevRef.current };
}
