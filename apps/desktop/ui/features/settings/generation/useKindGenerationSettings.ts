import { useCallback, useEffect, useRef, useState } from 'react';
import {
  studioMediaDefault,
  studioMediaDefaultSet,
} from '../../../platform/tauri/studio/media-default.js';
import {
  studioMediaModels,
  type MediaCatalogKind,
  type StudioMediaCatalog,
} from '../../../platform/tauri/studio/media-models.js';
import { selectedRef } from './model/image-models.js';

export type KindGenerationState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; catalog: StudioMediaCatalog; deviceDefault: string | null };

export function useKindGenerationSettings(kind: Exclude<MediaCatalogKind, 'image'>) {
  const [state, setState] = useState<KindGenerationState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const savingRef = useRef(false);
  const liveRef = useRef(true);

  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    setSaveFailed(false);
    const force = attempt > 0;
    Promise.all([
      studioMediaModels(kind, force ? { refresh: true } : undefined),
      studioMediaDefault(kind),
    ]).then(
      ([catalog, deviceDefault]) => {
        if (active) setState({ status: 'ready', catalog, deviceDefault });
      },
      () => {
        if (active) setState({ status: 'failed' });
      },
    );
    return () => {
      active = false;
    };
  }, [kind, attempt]);

  const choose = useCallback(
    async (model: string): Promise<void> => {
      if (savingRef.current) return;
      savingRef.current = true;
      setSavingTarget(model);
      setSaveFailed(false);
      try {
        const saved = await studioMediaDefaultSet(kind, model);
        if (liveRef.current) {
          setState((cur) =>
            cur.status === 'ready' ? { ...cur, deviceDefault: saved } : cur,
          );
        }
      } catch {
        if (liveRef.current) setSaveFailed(true);
      } finally {
        savingRef.current = false;
        if (liveRef.current) setSavingTarget(null);
      }
    },
    [kind],
  );

  const selected =
    state.status === 'ready'
      ? selectedRef(state.deviceDefault, state.catalog.models, state.catalog.defaultRef)
      : null;

  return {
    state,
    selected,
    saving: savingTarget !== null,
    savingTarget,
    saveFailed,
    choose,
    retry: () => setAttempt((n) => n + 1),
  };
}
