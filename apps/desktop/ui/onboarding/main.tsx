/**
 * Onboarding window entry — mounts the React root for the first-run wizard.
 * Why: each window is its own Vite page (no client router); this is the
 * onboarding page's only script, replacing the old vanilla main.ts renderer.
 * How it fits: index.html #root → createRoot → <StrictMode><Wizard/> →
 * shared/react hooks → ipc.ts → Rust core.
 */
// Tailwind utilities + @theme tokens; onboarding.css itself loads via index.html <link>.
import '../styles/tailwind.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Wizard } from './Wizard';

// Fetch the mount point or fail loudly — a silent miss renders a dead wizard.
const root = document.getElementById('root');
if (!root) throw new Error('onboarding: missing element #root');

// StrictMode double-mounts effects in dev so leaked subscriptions and
// double-fired one-shots surface immediately (shared/react handles both).
createRoot(root).render(
  <StrictMode>
    <Wizard />
  </StrictMode>,
);
