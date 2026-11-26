import '../styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ThemeProvider } from '../components/AppTheme.js';
import { installGlobalErrorLogging } from '../platform/logging/index.js';
import { CompanionApp } from './CompanionApp.js';

installGlobalErrorLogging('companion-window');

// The window is transparent so only the pill is seen; the shared stylesheet would paint a page color.
document.documentElement.style.background = 'transparent';
document.body.style.background = 'transparent';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider withLayers={false}>
      <CompanionApp />
    </ThemeProvider>
  </StrictMode>,
);
