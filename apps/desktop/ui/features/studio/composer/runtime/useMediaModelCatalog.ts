import { useEffect, useRef, useState } from 'react';
import { isOssMode } from '../../../../platform/oss/oss-mode.js';
import { onOssProvidersChanged } from '../../../../platform/oss/oss-providers.js';
import {
  studioMediaModels,
  type MediaCatalogKind,
  type StudioMediaCatalog,
} from '../../../../platform/tauri/studio/media-models.js';

export interface MediaCatalogState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  catalog: StudioMediaCatalog | null;
  unconfigured?: boolean;
  retry: () => void;
}

interface Loaded {
  lifetime: string;
  catalog: StudioMediaCatalog | null;
  loading: boolean;
  failed: boolean;
  unconfigured: boolean;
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
    if (!enabled || !isOssMode()) return undefined;
    let active = true;
    const offPromise = onOssProvidersChanged(() => {
      if (active) setAttempt((n) => n + 1);
    });
    return () => {
      active = false;
      void offPromise.then((off) => off()).catch(() => undefined);
    };
  }, [enabled]);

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
      unconfigured: false,
    }));
    studioMediaModels(kind).then(
      (catalog) => {
        if (active && current.current === key) {
          setLoaded({ lifetime: scopedLifetime, catalog, loading: false, failed: false, unconfigured: false });
        }
      },
      (err: unknown) => {
        const unconfigured =
          typeof err === 'object' && err !== null && 'code' in err && err.code === 'generation_not_configured';
        if (active && current.current === key) {
          setLoaded((prev) => ({
            lifetime: scopedLifetime,
            catalog: unconfigured ? null : prev?.lifetime === scopedLifetime ? prev.catalog : null,
            loading: false,
            failed: true,
            unconfigured,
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
    unconfigured: own?.unconfigured === true,
    retry: () => setAttempt((n) => n + 1),
  };
}
