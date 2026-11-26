import { useCallback, useEffect, useState } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import { keepAwakeSupported, setKeepAwake } from '../../../platform/tauri/app.js';
import { DEFAULT_KEEP_AWAKE_MODE, KEEP_AWAKE_STORAGE_KEY, parseKeepAwakeMode, shouldStayAwake, type KeepAwakeMode } from '../model/keep-awake.js';

/** Re-asserts a hold that macOS or a crash ended, the way Orca retries its assertion. */
const REASSERT_MS = 30_000;

function readMode(): KeepAwakeMode {
  try {
    return parseKeepAwakeMode(window.localStorage.getItem(KEEP_AWAKE_STORAGE_KEY));
  } catch {
    return DEFAULT_KEEP_AWAKE_MODE;
  }
}

/**
 * Owns the person's keep-awake choice and mirrors the derived on/off to the native side.
 * `active` is what the native side reports it is holding, not what was asked for, so the
 * indicator never claims a hold that failed to start.
 */
export function useKeepAwake(workingAgents: number): {
  supported: boolean;
  mode: KeepAwakeMode;
  active: boolean;
  setMode: (mode: KeepAwakeMode) => void;
} {
  const [supported, setSupported] = useState(false);
  const [mode, setModeState] = useState<KeepAwakeMode>(readMode);
  const [held, setHeld] = useState(false);
  const wanted = supported && shouldStayAwake(mode, workingAgents);

  useEffect(() => {
    let cancelled = false;
    void keepAwakeSupported().then((value) => { if (!cancelled) setSupported(value); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => () => {
    void setKeepAwake(false).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!supported) return undefined;
    let cancelled = false;
    const apply = (): void => {
      void setKeepAwake(wanted)
        .then((value) => {
          if (cancelled) return;
          setHeld(value);
          if (wanted && !value) {
            showErrorToast("Couldn't keep Mac awake. Try again.", 'keep-awake');
          }
        })
        .catch(() => {
          if (cancelled) return;
          setHeld(false);
          if (wanted) {
            showErrorToast("Couldn't keep Mac awake. Try again.", 'keep-awake');
          }
        });
    };
    apply();
    if (!wanted) return () => { cancelled = true; };
    const timer = setInterval(apply, REASSERT_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [supported, wanted]);

  const setMode = useCallback((next: KeepAwakeMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, next);
    } catch {
      // The choice still applies for this session.
    }
  }, []);

  return { supported, mode, active: wanted && held, setMode };
}
