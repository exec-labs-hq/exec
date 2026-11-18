import { useEffect } from 'react';

import { ensureAndRevealAuthWindow } from '../../../platform/tauri/window.js';

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

/**
 * Asks the shell to build and show the sign-in window once Clerk says this launch needs it.
 * The shell ignores the request unless it skipped that window at launch, so the default lifecycle
 * is unchanged. Retries are bounded; if all fail the shell shows the Console's signed-out notice.
 */
export function RevealAuthWindow(): null {
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    const attempt = (index: number): void => {
      void ensureAndRevealAuthWindow().catch(() => {
        const delay = RETRY_DELAYS_MS[index];
        if (current && delay !== undefined) timer = window.setTimeout(() => attempt(index + 1), delay);
      });
    };
    attempt(0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, []);
  return null;
}
