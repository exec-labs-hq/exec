import { useEffect, useState } from 'react';

import { loopDiagnostics } from '../api.js';

/** How often the health of the background work is re-read. */
const HEALTH_INTERVAL_MS = 60_000;

/**
 * One sentence when the background work behind Loops is not keeping up, and
 * nothing at all when it is.
 */
export function useLoopHealth(): string | null {
  const [trouble, setTrouble] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const health = await loopDiagnostics();
        if (!live) return;
        const scheduler = health.subsystems.find((entry) => entry.subsystem === 'scheduler');
        if (scheduler && (scheduler.state === 'failed' || scheduler.state === 'delayed')) {
          setTrouble(
            'Scheduled Loops may not be starting on time on this computer. Everything already recorded is safe.',
          );
          return;
        }
        // A Run waiting behind a Project that is at its limit is waiting
        // correctly. Only a long wait that nothing explains needs attention.
        const stuck =
          health.oldestWaitingAgeMs !== null &&
          health.oldestWaitingAgeMs > 60 * 60 * 1000 &&
          health.projectsAtCapacity === 0 &&
          health.executingDepth === 0;
        if (stuck) {
          setTrouble('A Run has been waiting to start for over an hour.');
          return;
        }
        setTrouble(null);
      } catch {
        // Health that cannot be read is unknown, not unhealthy.
        if (live) setTrouble(null);
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), HEALTH_INTERVAL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);

  return trouble;
}
