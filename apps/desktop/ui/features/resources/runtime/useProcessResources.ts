import { useEffect, useState } from 'react';

import { getProcessResources, type ProcessResources } from '../api/client.js';

const POLL_MS = 5000;

/**
 * Samples the process table every few seconds while the window is visible.
 * One request is ever in flight, a hidden window stops polling, and a failed
 * sample keeps the last good value instead of flashing an error in the chrome.
 */
export function useProcessResources(): ProcessResources | null {
  const [resources, setResources] = useState<ProcessResources | null>(null);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sample = async (): Promise<void> => {
      if (document.visibilityState === 'visible') {
        try {
          const next = await getProcessResources();
          if (!cancelled && next) setResources(next);
        } catch {
          // Keep the previous sample.
        }
      }
      if (!cancelled) timer = setTimeout(() => void sample(), POLL_MS);
    };
    void sample();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return resources;
}
