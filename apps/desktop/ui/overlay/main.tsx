/**
 * Overlay window root — mounts <Pill/> and owns the ONE state:changed
 * subscription so native overlay sizing stays auditable in one handler.
 * Why: resizeFor(state) must run before React paints state-dependent content,
 * otherwise the native window can clip captions, gates, or tool rows.
 * How it fits: core state:changed → resizeFor(state) → prev/current refs →
 * setState → <Pill current prev/> → shared cluster and status content.
 */
// Tailwind/Astryx globals first; overlay.css follows so window-local chrome wins.
import '../styles/index.css';
import './overlay.css';
import { StrictMode, useEffect, useRef, useState, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { AppTheme } from '../shared/AppTheme.js';
import type { ErrorPayload, StateChangedPayload } from '../shared/events.js';
import { getState, resizeFor } from '../shared/ipc.js';
import { useCoreEvent } from '../shared/react/index.js';
import { Pill } from './Pill';

/**
 * Mirror the FSM into React while sending the native resize request first.
 * One subscription preserves event order and records the previous state for
 * transition cues without adding another state abstraction.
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
    <AppTheme>
      <OverlayRoot />
    </AppTheme>
  </StrictMode>,
);
