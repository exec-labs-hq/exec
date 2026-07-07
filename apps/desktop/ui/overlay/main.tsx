/**
 * Overlay window root — mounts <Pill/> and owns the ONE state:changed
 * subscription so the §9 resize handshake stays auditable in a single handler.
 * Why: the native window must start resizing BEFORE React swaps faces —
 * resizeFor(state) is called synchronously inside the event handler, ahead of
 * any setState, so the panel tween and the 120ms content cross-fade animate
 * together instead of the pill clipping mid-tween. React's automatic batching
 * can only delay the render, never reorder it before the invoke.
 * How it fits: core state:changed → resizeFor(state) → prev/current refs →
 * setState → <Pill current prev/> → faces render → ipc.ts commands.
 */
// Tailwind/Astryx globals first; overlay.css follows so window-local chrome wins.
import '../styles/tailwind.css';
import './overlay.css';
import { StrictMode, useEffect, useRef, useState, type JSX } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { neutralTheme } from '../../src/themes/neutral/neutralTheme';
import type { ErrorPayload, StateChangedPayload } from '../shared/events.js';
import { getState, resizeFor } from '../shared/ipc.js';
import { useCoreEvent } from '../shared/react/index.js';
import { Pill } from './Pill';

/**
 * Root component: mirrors the FSM into React with the resize request
 * prepended. This deliberately inlines useAppStateWithPrev's ref-mirrored
 * `prev` instead of calling it: a second, hook-owned subscription (or one
 * inside Pill — child effects register first) could not guarantee that
 * resizeFor leaves before the state listener runs. One handler, one order.
 */
function OverlayRoot(): JSX.Element {
  const [current, setCurrent] = useState<StateChangedPayload | null>(null);
  // Error pulled from get_state on mount (see below). Live `error` events reach
  // Pill via its own subscription; this only seeds the boot-failure case whose
  // event fired before this webview's listeners existed.
  const [initialError, setInitialError] = useState<ErrorPayload | null>(null);
  // Refs move inside the handler (not the setState updater) so `prev` records
  // the true transition edge exactly once per FSM event, whatever re-renders.
  const currentRef = useRef<StateChangedPayload | null>(null);
  const prevRef = useRef<StateChangedPayload | null>(null);

  useCoreEvent('state:changed', (p) => {
    void resizeFor(p.state); // §9: native resize request FIRST, before any setState
    prevRef.current = currentRef.current;
    currentRef.current = p;
    setCurrent(p);
  });

  // Pull once on mount: tauri never replays events, and a fast sidecar-boot
  // FAILURE broadcasts its error/state before these listeners register. Only
  // seed if no live event has landed yet (currentRef still null), so a race
  // where state:changed arrives first never gets overwritten by stale pull data.
  useEffect(() => {
    void getState().then(({ state, error }) => {
      if (currentRef.current === null && state) {
        void resizeFor(state.state);
        currentRef.current = state;
        setCurrent(state);
      }
      if (error) setInitialError(error);
    });
  }, []);

  return <Pill current={current} prev={prevRef.current} initialError={initialError} />;
}

const el = document.getElementById('root');
if (!el) throw new Error('overlay: #root missing');

// UI-only dev (`npm run ui`): no Tauri runtime, so mount the browser toolbar
// that drives the pill through every state by hand. Dynamic import + this guard
// keep the harness out of the shipped bundle (`import.meta.env.DEV` is false in
// `vite build`; `make dev`/Tauri sets __TAURI_INTERNALS__, so it stays off there).
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  void import('../shared/dev-harness.js').then((m) => m.installOverlayDevControls());
}

createRoot(el).render(
  <StrictMode>
    <Theme theme={neutralTheme} mode="dark">
      <OverlayRoot />
    </Theme>
  </StrictMode>,
);
