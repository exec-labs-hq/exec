/**
 * Barrel for the reusable React IPC seam - the hooks every window root imports
 * instead of reaching into platform modules directly.
 * Why: keeps the React-side surface of the IPC contract in one import line,
 * so window code never re-implements subscribe/teardown or level plumbing.
 * How it fits: window root (overlay/console/auth) -> this barrel ->
 * useCoreEvent -> typed platform event listener -> Rust core.
 *
 * Smoke usage (the compile-me shape):
 *
 *   import { emitConsoleReady } from '../../platform/tauri/app.js';
 *   import { useAppStateWithPrev, useCoreEvent, useEmitOnceAfterPaint }
 *     from './index.js';
 *
 *   function VoiceIndicator(): React.JSX.Element | null {
 *     const { current, prev } = useAppStateWithPrev();
 *     useEmitOnceAfterPaint(() => void emitConsoleReady()); // console root only
 *     useCoreEvent('voice:muted', ({ muted }) => console.log(muted));
 *     const locked = current?.state === 'handsfree_locked';
 *     if (locked && prev?.state !== 'handsfree_locked') {
 *       // entry edge: play the lock ceremony exactly once
 *     }
 *     return null;
 *   }
 *   void VoiceIndicator;
 */
export { useCoreEvent } from './use-core-event.js';
export { useServiceHealth } from './use-service-health.js';
export { useAppState, useAppStateWithPrev } from './use-app-state.js';
export { useEmitOnceAfterPaint } from './once.js';
export { afterNextPaint } from './paint.js';
