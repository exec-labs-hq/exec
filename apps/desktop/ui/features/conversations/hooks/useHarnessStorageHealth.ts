import { useEffect, useState } from 'react';

import type { HarnessStorageHealthState } from '../../../entities/harness/model/lifecycle.js';
import { onHarnessStorageHealth } from '../../../platform/tauri/harness/events.js';

/** Mirrors the typed Harness writer health event for conversation consumers. */
export function useHarnessStorageHealth(): HarnessStorageHealthState {
  const [storageHealth, setStorageHealth] = useState<HarnessStorageHealthState>('healthy');

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void onHarnessStorageHealth(setStorageHealth).then((stop) => {
      if (active) unlisten = stop;
      else stop();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  return storageHealth;
}
