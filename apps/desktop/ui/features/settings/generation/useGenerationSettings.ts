import { useCallback, useEffect, useState } from 'react';
import { studioImageDefault, studioImageDefaultSet } from '../../../platform/tauri/studio/image-default.js';
import { studioImageModels, type StudioImageCatalog } from '../../../platform/tauri/studio/image-models.js';
import { selectedRef } from './model/image-models.js';

type GenerationSettingsState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; catalog: StudioImageCatalog; deviceDefault: string | null };

/**
 * The image catalog and this device's default, loaded together. A choice is confirmed by native before it is
 * shown, so a refused save leaves the previous default on screen rather than appearing to have worked.
 */
export function useGenerationSettings() {
  const [state, setState] = useState<GenerationSettingsState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    Promise.all([studioImageModels(), studioImageDefault()]).then(
      ([catalog, deviceDefault]) => { if (live) setState({ status: 'ready', catalog, deviceDefault }); },
      () => { if (live) setState({ status: 'failed' }); },
    );
    return () => { live = false; };
  }, [attempt]);

  const choose = useCallback(async (model: string | null): Promise<void> => {
    setSaving(true);
    setSaveFailed(false);
    try {
      const saved = await studioImageDefaultSet(model);
      setState((current) => current.status === 'ready' ? { ...current, deviceDefault: saved } : current);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }, []);

  const selected = state.status === 'ready'
    ? selectedRef(state.deviceDefault, state.catalog.models, state.catalog.defaultRef) : null;
  return { state, selected, saving, saveFailed, choose, retry: () => setAttempt((value) => value + 1) };
}
