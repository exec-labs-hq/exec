import { useEffect, useRef } from 'react';
import { on } from '../../../platform/tauri/events.js';
import { studioPopoutReturn } from '../../../platform/tauri/studio/popout.js';

/**
 * The shell asks a canvas window to go back when its ✕ or its tab's ✕ is
 * pressed. A retired account has nothing left to settle, so that hands back
 * directly instead of waiting on a session that can no longer close.
 */
export function usePopoutReturnRequests(returnToWorkspace: () => Promise<void>): void {
  const latest = useRef(returnToWorkspace);
  latest.current = returnToWorkspace;
  useEffect(() => {
    let mounted = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (mounted ? void stops.push(stop) : stop());
    void on('studio://popout-close-requested', () => void latest.current()).then(keep);
    void on('studio://retired', () => {
      void studioPopoutReturn().catch((error: unknown) => {
        console.error('[canvas] failed to return after the account changed:', error);
      });
    }).then(keep);
    return () => {
      mounted = false;
      stops.forEach((stop) => stop());
    };
  }, []);
}
