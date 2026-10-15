import { useEffect, useRef, useState } from 'react';
import { studioImageModels, type StudioImageCatalog } from '../../../../platform/tauri/studio/image-models.js';

export interface ImageCatalogState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** The last catalog loaded in this owner lifetime, kept in memory only. It never authorizes a purchase. */
  catalog: StudioImageCatalog | null;
  /** A refresh failed after a catalog was known, so its prices may be out of date. */
  stale: boolean;
  retry: () => void;
}

interface Loaded { lifetime: string; catalog: StudioImageCatalog | null; loading: boolean; failed: boolean }

/** Loads the catalog once per owner lifetime, only while `enabled`; a result for a retired lifetime is dropped. */
export function useImageModelCatalog(lifetimeKey: string, enabled: boolean): ImageCatalogState {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const key = `${lifetimeKey}:${attempt}`;
    if (current.current === key) return;
    current.current = key;
    setLoaded((prev) => ({ lifetime: lifetimeKey, catalog: prev?.lifetime === lifetimeKey ? prev.catalog : null, loading: true, failed: false }));
    studioImageModels().then(
      (catalog) => { if (current.current === key) setLoaded({ lifetime: lifetimeKey, catalog, loading: false, failed: false }); },
      () => { if (current.current === key) setLoaded((prev) => ({ lifetime: lifetimeKey, catalog: prev?.lifetime === lifetimeKey ? prev.catalog : null, loading: false, failed: true })); },
    );
  }, [lifetimeKey, enabled, attempt]);
  const own = loaded?.lifetime === lifetimeKey ? loaded : null;
  const status = !own ? (enabled ? 'loading' : 'idle') : own.loading ? 'loading' : own.failed ? 'error' : 'ready';
  return {
    status,
    catalog: own?.catalog ?? null,
    stale: own?.failed === true && own.catalog !== null,
    retry: () => setAttempt((value) => value + 1),
  };
}
