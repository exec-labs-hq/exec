/**
 * Toast window root — mounts <Toast/> under React StrictMode.
 * Why: each window is its own vite page; this is the toast page's only script.
 * How it fits: index.html #root → createRoot → <Toast/> → shared react hooks
 * → ipc.ts → Rust core.
 */
// Tailwind utilities + @theme tokens; toast.css itself loads via index.html <link>.
import '../styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppTheme } from '../shared/AppTheme.js';
import { Toast } from './Toast';

const el = document.getElementById('root');
if (!el) throw new Error('toast: #root missing');

createRoot(el).render(
  <StrictMode>
    <AppTheme>
      <Toast />
    </AppTheme>
  </StrictMode>,
);
