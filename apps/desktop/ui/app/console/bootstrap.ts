import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { installClerkDesktopBridge } from '../../platform/clerk/clerk-desktop-bridge.js';
import { installClerkFapiTransport } from '../../platform/clerk/clerk-fapi-transport.js';
import { isOssMode } from '../../platform/oss/oss-mode.js';
/** Installs Console-wide Clerk bridges, then mounts the supplied provider tree. */
export function mountConsole(application: ReactNode): void {
  // Fail loudly at boot if the skeleton is broken - a silently half-mounted console
  // would still ack console:ready and strand the user on a blank window.
  const el = document.getElementById('root');
  if (!el) throw new Error('console: #root missing');
  if (!isOssMode()) {
    installClerkDesktopBridge();
    if (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY) {
      installClerkFapiTransport(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY);
    }
  }

  createRoot(el).render(application);
}
