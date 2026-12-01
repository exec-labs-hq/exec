import { useEffect, useState } from 'react';

import {
  getMemorySettings,
  updateMemorySettings,
  type MemorySettings,
  type MemorySettingsPatch,
} from '../../../memory/public.js';

export interface MemorySettingsState {
  settings: MemorySettings | null;
  error: string | null;
  save: (patch: MemorySettingsPatch) => Promise<void>;
}

/** Owns bounded reads and partial writes for the local Memory settings document. */
export function useMemorySettings({ enabled = true }: { enabled?: boolean } = {}): MemorySettingsState {
  const [settings, setSettings] = useState<MemorySettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setSettings(null);
      setError(null);
      return undefined;
    }
    let live = true;
    getMemorySettings()
      .then((value) => {
        if (live) setSettings(value);
      })
      .catch(() => {
        if (live) setError('Memory is unavailable right now.');
      });
    return () => {
      live = false;
    };
  }, [enabled]);

  const save = async (patch: MemorySettingsPatch): Promise<void> => {
    try {
      const next = await updateMemorySettings(patch);
      setSettings(next);
      setError(null);
    } catch {
      setError('That change could not be saved.');
    }
  };

  return { settings, error, save };
}
