/**
 * Onboarding window entry — mounts the React root for the first-run wizard.
 * Why: each window is its own Vite page (no client router); this is the
 * onboarding page's only script. The <Theme> wrapper (same as the overlay's)
 * registers the neutral icon set so Astryx <Icon> resolves the permission
 * status glyphs, and pins dark mode to match the window's tint.
 * How it fits: index.html #root → createRoot → <StrictMode><Theme><Wizard/> →
 * shared/react hooks → ipc.ts → Rust core.
 */
// Tailwind utilities + @theme tokens; onboarding.css itself loads via index.html <link>.
import '../styles/tailwind.css';
import { StrictMode } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { createRoot } from 'react-dom/client';
import { neutralTheme } from '../../src/themes/neutral/neutralTheme';
import { Wizard } from './Wizard';

// Fetch the mount point or fail loudly — a silent miss renders a dead wizard.
const root = document.getElementById('root');
if (!root) throw new Error('onboarding: missing element #root');

// UI-only dev (`npm run dev`): no Tauri runtime, so the perms ladder and the two
// live gesture steps have nothing to react to. This mounts a toolbar that fakes
// perms + drives the FSM so the whole flow is walkable in a browser. Dynamic
// import + this guard keep the harness out of the shipped bundle (same pattern
// as the overlay/hub), and __TAURI_INTERNALS__ keeps it off under `make dev`.
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  void import('./onboarding-dev-harness.js').then((m) => m.installOnboardingDevControls());
}

// StrictMode double-mounts effects in dev so leaked subscriptions and
// double-fired one-shots surface immediately (shared/react handles both).
createRoot(root).render(
  <StrictMode>
    <Theme theme={neutralTheme} mode="dark">
      <Wizard />
    </Theme>
  </StrictMode>,
);
