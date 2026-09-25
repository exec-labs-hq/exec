import { useCallback, useEffect, useRef, useState } from 'react';

import type { BrowserImportResult } from '../../../../platform/tauri/browser.js';
import {
  browserProfileCreate,
  browserProfileDelete,
  browserProfileSwitch,
  browserProfileSync,
  browserProfiles,
  onBrowserProfilesChanged,
  type BrowserProfile,
  type BrowserProfiles,
} from '../../../../platform/tauri/browser-profiles.js';

export type BrowserProfileAction = 'switch' | 'create' | 'sync' | 'delete';

export interface BrowserProfilesController {
  /** Null until first read, and in a plain web preview. */
  profiles: BrowserProfiles | null;
  /** The profile the whole browser uses now. */
  active: BrowserProfile | null;
  /** The action in flight; one at a time. */
  pending: { action: BrowserProfileAction; id: string | null } | null;
  error: string | null;
  /** What the last sync from this caller brought in. */
  lastSync: { id: string; result: BrowserImportResult } | null;
  /** Each resolves to whether it succeeded; a failure is in `error`. */
  switchTo: (id: string) => Promise<boolean>;
  create: () => Promise<boolean>;
  sync: (id: string) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * The browser's profiles, and switching, adding, syncing, and removing them.
 *
 * Refetched on every native change, so every window agrees; only the latest
 * read is kept, so a slow earlier one never overwrites it. The list is never
 * edited optimistically: native is the only source of truth.
 */
export function useBrowserProfiles(): BrowserProfilesController {
  const [profiles, setProfiles] = useState<BrowserProfiles | null>(null);
  const [pending, setPending] = useState<BrowserProfilesController['pending']>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSync, setLastSync] = useState<BrowserProfilesController['lastSync']>(null);
  // The guard is a ref, not state, so two clicks in one frame still see it.
  const inFlightRef = useRef(false);

  useEffect(() => {
    let alive = true;
    let latest = 0;
    const load = (): void => {
      const request = ++latest;
      void browserProfiles()
        .then((next) => { if (alive && request === latest) setProfiles(next); })
        .catch(() => { /* Kept as is; the next change event reads again. */ });
    };
    load();
    const unlisten = onBrowserProfilesChanged(load);
    return () => {
      alive = false;
      void unlisten.then((stop) => stop());
    };
  }, []);

  const run = useCallback(<T,>(
    action: BrowserProfileAction,
    id: string | null,
    work: () => Promise<T>,
    fallback: string,
    done?: (value: T) => void,
  ): Promise<boolean> => {
    if (inFlightRef.current) return Promise.resolve(false);
    inFlightRef.current = true;
    setPending({ action, id });
    setError(null);
    return work()
      .then((value) => {
        done?.(value);
        return true;
      })
      .catch((cause: unknown) => {
        setError(messageOf(cause, fallback));
        return false;
      })
      .finally(() => {
        inFlightRef.current = false;
        setPending(null);
      });
  }, []);

  const active = profiles?.profiles.find((profile) => profile.id === profiles.activeId) ?? null;
  return {
    profiles,
    active,
    pending,
    error,
    lastSync,
    switchTo: (id) => run('switch', id, () => browserProfileSwitch(id), 'Could not switch profiles. Try again.'),
    create: () => run('create', null, browserProfileCreate, 'Could not add a profile. Try again.'),
    sync: (id) => run('sync', id, () => browserProfileSync(id), 'Sync did not finish. Try again.', (result) => setLastSync({ id, result })),
    remove: (id) => run('delete', id, () => browserProfileDelete(id), 'Could not remove the profile. Try again.'),
  };
}
