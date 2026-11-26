import { useEffect, useRef, useState } from 'react';
import {
  studioMediaModels,
  type MediaCatalogKind,
  type StudioMediaCatalog,
} from '../../../../platform/tauri/studio/media-models.js';

export interface MediaCatalogState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  catalog: StudioMediaCatalog | null;
  retry: () => void;
}

interface Loaded {
  lifetime: string;
  catalog: StudioMediaCatalog | null;
  loading: boolean;
  failed: boolean;
}

export function useMediaModelCatalog(
  kind: MediaCatalogKind,
  lifetimeKey: string,
  enabled: boolean,
): MediaCatalogState {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<string | null>(null);
  const scopedLifetime = `${kind}:${lifetimeKey}`;

  useEffect(() => {
    if (!enabled) return;
    const key = `${scopedLifetime}:${attempt}`;
    if (current.current === key) return;
    current.current = key;
    let active = true;
    setLoaded((prev) => ({
      lifetime: scopedLifetime,
      catalog: prev?.lifetime === scopedLifetime ? prev.catalog : null,
      loading: true,
      failed: false,
    }));
    studioMediaModels(kind).then(
      (catalog) => {
        if (active && current.current === key) {
          setLoaded({ lifetime: scopedLifetime, catalog, loading: false, failed: false });
        }
      },
      () => {
        if (active && current.current === key) {
          setLoaded((prev) => ({
            lifetime: scopedLifetime,
            catalog: prev?.lifetime === scopedLifetime ? prev.catalog : null,
            loading: false,
            failed: true,
          }));
        }
      },
    );
    return () => {
      active = false;
      setLoaded((prev) => {
        if (prev?.lifetime === scopedLifetime && prev.loading && current.current === key) current.current = null;
        return prev;
      });
    };
  }, [kind, scopedLifetime, enabled, attempt]);

  const own = loaded?.lifetime === scopedLifetime ? loaded : null;
  const status = !own
    ? enabled
      ? 'loading'
      : 'idle'
    : own.loading
      ? 'loading'
      : own.failed
        ? 'error'
        : 'ready';
  return {
    status,
    catalog: own?.catalog ?? null,
    retry: () => setAttempt((n) => n + 1),
  };
}
