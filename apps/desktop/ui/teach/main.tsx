import '../styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ThemeProvider } from '../components/AppTheme.js';
import { OverlayApp } from '../features/teaching/components/OverlayApp.js';
import { StageApp } from '../features/teaching/components/StageApp.js';

// The overlay is transparent so only the marks are seen; the shared stylesheet would paint a page color.
const overlay = new URLSearchParams(window.location.search).get('surface') === 'overlay';
if (overlay) {
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>{overlay ? <OverlayApp /> : <StageApp />}</ThemeProvider>
  </StrictMode>,
);
