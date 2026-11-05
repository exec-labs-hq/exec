import { useCallback, useEffect, useState } from 'react';

import { keepAwakeSupported, setKeepAwake } from '../../../platform/tauri/app.js';
import { KEEP_AWAKE_STORAGE_KEY, parseKeepAwakeMode, shouldStayAwake, type KeepAwakeMode } from '../model/keep-awake.js';

function readMode(): KeepAwakeMode {
  try {
    return parseKeepAwakeMode(window.localStorage.getItem(KEEP_AWAKE_STORAGE_KEY));
  } catch {
    return 'off';
  }
}

/**
 * Owns the person's keep-awake choice and mirrors the derived on/off to the native side.
 * The native call is idempotent, and a failed call only means the Mac sleeps as it would anyway.
 */
export function useKeepAwake(workingAgents: number): {
  supported: boolean;
  mode: KeepAwakeMode;
  active: boolean;
  setMode: (mode: KeepAwakeMode) => void;
} {
  const [supported, setSupported] = useState(false);
  const [mode, setModeState] = useState<KeepAwakeMode>(readMode);
  const active = supported && shouldStayAwake(mode, workingAgents);

  useEffect(() => {
    let cancelled = false;
    void keepAwakeSupported().then((value) => { if (!cancelled) setSupported(value); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (supported) void setKeepAwake(active).catch(() => undefined);
  }, [supported, active]);

  const setMode = useCallback((next: KeepAwakeMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, next);
    } catch {
      // The choice still applies for this session.
    }
  }, []);

  return { supported, mode, active, setMode };
}
