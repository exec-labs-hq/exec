import { useEffect, useState } from 'react';

import { ossProvidersGet } from '../../../platform/oss/oss-providers.js';

/**
 * Asks the native shell once whether it runs in self-hosted mode, for a window that was built for the
 * cloud. Resolves to `true` only on a confirmed mismatch. Any failure is "no information", never an
 * error: a commercial window must keep working when the probe cannot run.
 */
export function useRustOssModeProbe(enabled: boolean): boolean {
  const [shellIsOss, setShellIsOss] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    void ossProvidersGet()
      .then((status) => {
        if (active && status.ossMode === true) setShellIsOss(true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [enabled]);
  return enabled && shellIsOss;
}
