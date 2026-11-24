import { useCallback, useEffect, useRef, useState } from 'react';
import { studioImageDefault, studioImageDefaultSet } from '../../../platform/tauri/studio/image-default.js';
import { studioImageModels, type StudioImageCatalog } from '../../../platform/tauri/studio/image-models.js';
import { modelPrice, selectedRef } from './model/image-models.js';

export type GenerationSettingsState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; catalog: StudioImageCatalog; deviceDefault: string | null };

const hasUnpricedModels = (catalog: StudioImageCatalog): boolean =>
  catalog.models.some((model) => modelPrice(model) === null);

/**
 * The image catalog and this device's default, loaded together. A choice is confirmed by native before it is
 * shown, so a refused save leaves the previous default on screen rather than appearing to have worked.
 */
export function useGenerationSettings() {
  const [state, setState] = useState<GenerationSettingsState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const savingRef = useRef(false);
  const liveRef = useRef(true);

  useEffect(() => {
    liveRef.current = true;
    return () => { liveRef.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    setRefreshFailed(false);
    const force = attempt > 0;
    Promise.all([studioImageModels(force ? { refresh: true } : undefined), studioImageDefault()]).then(
      ([catalog, deviceDefault]) => {
        if (!active) return;
        setState({ status: 'ready', catalog, deviceDefault });
        if (!force && hasUnpricedModels(catalog)) {
          void studioImageModels({ refresh: true }).then((fresh) => {
            if (active) setState((cur) => (cur.status === 'ready' ? { ...cur, catalog: fresh } : cur));
          }, () => {});
        }
      },
      () => { if (active) setState({ status: 'failed' }); },
    );
    return () => { active = false; };
  }, [attempt]);

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      const [catalog, deviceDefault] = await Promise.all([studioImageModels({ refresh: true }), studioImageDefault()]);
      if (liveRef.current) setState({ status: 'ready', catalog, deviceDefault });
    } catch {
      if (liveRef.current) {
        setRefreshFailed(true);
        setState((cur) => (cur.status === 'ready' ? cur : { status: 'failed' }));
      }
    } finally {
      if (liveRef.current) setRefreshing(false);
    }
  }, []);

  const choose = useCallback(async (model: string): Promise<void> => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSavingTarget(model);
    setSaveFailed(false);
    try {
      const saved = await studioImageDefaultSet(model);
      if (liveRef.current) {
        setState((current) => current.status === 'ready' ? { ...current, deviceDefault: saved } : current);
      }
    } catch {
      if (liveRef.current) setSaveFailed(true);
    } finally {
      savingRef.current = false;
      if (liveRef.current) setSavingTarget(null);
    }
  }, []);

  const selected = state.status === 'ready'
    ? selectedRef(state.deviceDefault, state.catalog.models, state.catalog.defaultRef)
    : null;
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return {
    state,
    selected,
    saving: savingTarget !== null,
    savingTarget,
    saveFailed,
    refreshing,
    refreshFailed,
    refresh,
    choose,
    retry,
  };
}
