/**
 * In-browser mock event bus — the plumbing that lets the UI run with no Tauri.
 * Why: every window subscribes to core events through ipc.ts `on()`, which calls
 * Tauri's `listen()`; that throws in a plain browser (`npm run ui`). This tiny
 * bus stands in for the core so the dev toolbar can replay events by hand and
 * every face renders without booting Rust or Voice Input Host.
 * How it fits: dev-harness.ts (the on-screen toolbar) calls `devEmit(...)`;
 * ipc.ts routes `on()`/`getState()` here whenever it detects no Tauri runtime.
 * Never exercised in the real app — every caller is gated on `import.meta.env.DEV`
 * plus an absent `__TAURI_INTERNALS__`, so `vite build` dead-eliminates the path.
 */
import type { EventPayloadMap, StateChangedPayload } from './events.js';

// One set of handlers per event name. Untyped internally (the typed surface is
// ipc.ts); we cast at the boundary so callers still get EventPayloadMap safety.
type AnyHandler = (payload: unknown) => void;
const listeners = new Map<string, Set<AnyHandler>>();

// Remember the last state so a window mounting AFTER the toolbar set a state
// still paints it via getState() — mirrors that Tauri never replays events.
let lastState: StateChangedPayload | null = null;

/**
 * Register a handler for `event`; returns an unsubscribe function (the mock
 * stand-in for Tauri's UnlistenFn). Called only from ipc.ts `on()` in browser mode.
 */
export function devOn<E extends keyof EventPayloadMap>(
  event: E,
  handler: (payload: EventPayloadMap[E]) => void,
): () => void {
  let set = listeners.get(event);
  if (!set) {
    set = new Set();
    listeners.set(event, set);
  }
  set.add(handler as AnyHandler);
  return () => set.delete(handler as AnyHandler);
}

/**
 * Fire an event to every subscriber — the toolbar's one way to drive the UI.
 * `state:changed` is cached so late-mounting windows can pull it via getState().
 */
export function devEmit<E extends keyof EventPayloadMap>(
  event: E,
  payload: EventPayloadMap[E],
): void {
  if (event === 'state:changed') lastState = payload as StateChangedPayload;
  listeners.get(event)?.forEach((h) => h(payload));
}

/** The last broadcast state (or null) — ipc.ts `getState()` replays it on mount. */
export function devLastState(): StateChangedPayload | null {
  return lastState;
}
