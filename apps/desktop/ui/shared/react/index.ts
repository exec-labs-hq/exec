/**
 * Barrel for the shared React seam — hooks + components every window root
 * imports instead of reaching into shared/*.ts directly.
 * Why: keeps the React-side surface of the IPC contract in one import line,
 * so window code never re-implements subscribe/teardown or level plumbing.
 * How it fits: window root (overlay/hub/toast/onboarding) → this barrel →
 * useCoreEvent → ipc.ts → Rust core.
 *
 * Smoke usage (no test framework is installed — this is the compile-me shape):
 *
 *   import { StrictMode } from 'react';
 *   import { emitHubReady } from '../ipc.js';
 *   import { useAppStateWithPrev, useCoreEvent, useEmitOnceAfterPaint,
 *     usePerms, WaveformView } from '../react/index.js';
 *
 *   function Pill(): React.JSX.Element {
 *     const { current, prev } = useAppStateWithPrev();
 *     const perms = usePerms(); // null until first perms:changed = pending
 *     useEmitOnceAfterPaint(() => void emitHubReady());     // hub root only
 *     useCoreEvent('stt:partial', (p) => console.log(p.text));
 *     const locked = perms && current?.state === 'handsfree_locked';
 *     if (locked && prev?.state !== 'handsfree_locked') {
 *       // entry edge: play the lock ceremony exactly once
 *     }
 *     return (
 *       <WaveformView id="wave" colorVar="--listen"
 *         active={current?.state !== 'thinking'} />
 *     );
 *   }
 *   void StrictMode; void Pill;
 */
export { useCoreEvent } from './use-core-event.js';
export { useServiceHealth } from './use-service-health.js';
export { useAppState, useAppStateWithPrev } from './use-app-state.js';
export { usePerms } from './use-perms.js';
export { useVoiceKeys } from './use-voice-keys.js';
export { WaveformView, type WaveformViewProps } from './waveform';
export { useEmitOnceAfterPaint } from './once.js';
