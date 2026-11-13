import '../styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ThemeProvider } from '../components/AppTheme.js';
import { OverlayApp } from '../features/teaching/components/OverlayApp.js';

// The overlay is transparent so only the marks are seen; the shared stylesheet would paint a page color.
document.documentElement.style.background = 'transparent';
document.body.style.background = 'transparent';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider><OverlayApp /></ThemeProvider>
  </StrictMode>,
);
