/**
 * Barrel for the shared React seam - hooks + components every window root
 * imports instead of reaching into shared/*.ts directly.
 * Why: keeps the React-side surface of the IPC contract in one import line,
 * so window code never re-implements subscribe/teardown or level plumbing.
 * How it fits: window root (overlay/console/auth) -> this barrel ->
 * useCoreEvent -> ipc.ts -> Rust core.
 *
 * Smoke usage (no test framework is installed - this is the compile-me shape):
 *
 *   import { StrictMode } from 'react';
 *   import { emitHubReady } from '../ipc.js';
 *   import { useAppStateWithPrev, useCoreEvent, useEmitOnceAfterPaint,
 *     WaveformView } from '../react/index.js';
 *
 *   function VoiceIndicator(): React.JSX.Element {
 *     const { current, prev } = useAppStateWithPrev();
 *     useEmitOnceAfterPaint(() => void emitHubReady());     // hub root only
 *     useCoreEvent('voice:muted', ({ muted }) => console.log(muted));
 *     const locked = current?.state === 'handsfree_locked';
 *     if (locked && prev?.state !== 'handsfree_locked') {
 *       // entry edge: play the lock ceremony exactly once
 *     }
 *     return (
 *       <WaveformView id="wave" colorVar="--listen"
 *         active={current?.state !== 'thinking'} />
 *     );
 *   }
 *   void StrictMode; void VoiceIndicator;
 */
export { useCoreEvent } from './use-core-event.js';
export { useServiceHealth } from './use-service-health.js';
export { useAppState, useAppStateWithPrev } from './use-app-state.js';
export { WaveformView, type WaveformViewProps } from './waveform';
export { useEmitOnceAfterPaint } from './once.js';
export { afterNextPaint } from './paint.js';
