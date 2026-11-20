import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { subscribeArtifactChanges } from '../../artifacts/public.js';
import { useSavedCanvasRefresh } from '../../studio/public.js';
import { loadLibraryCatalogue, type CatalogueResult } from '../api/catalogue.js';
import { buildLibraryLocations } from '../model/locations.js';
import { libraryOpenTabs, mergeLibraryTabs } from '../model/merge-tabs.js';
import type { LibraryFilters, LibraryLocation } from '../model/types.js';

export interface LibraryCatalogueOptions {
  workspace: Workspace;
  filters: LibraryFilters;
  enabled: boolean;
  userId: string | null;
  activeThreadId: string | null;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: RefObject<Record<string, WorkspaceTabsState>>;
}

interface Snapshot extends CatalogueResult {
  scope: string;
  locations: LibraryLocation[];
  loading: boolean;
}

export function useLibraryCatalogue(options: LibraryCatalogueOptions) {
  const { workspace, enabled, userId, activeThreadId, workspaceTabs, workspaceTabsByThreadRef } = options;
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  const catalogueLocations = buildLibraryLocations(workspace, activeThreadId);
  const ownership = catalogueLocations
    .map(location =>
      JSON.stringify([
        location.repositoryId,
        location.path,
        [...(location.threadIds ?? (location.threadId ? [location.threadId] : []))].sort(),
      ]),
    )
    .sort();
  const scope = JSON.stringify([userId, ownership]);
  const [snapshot, setSnapshot] = useState<Snapshot>({
    scope: '',
    locations: [],
    items: [],
    errors: [],
    truncated: false,
    loading: false,
  });
  const visible = enabled && userId !== null;
  const hasSameScope = userId !== null && snapshot.scope === scope;
  useSavedCanvasRefresh((threadId) => catalogueLocations.some((location) =>
    location.threadId === threadId || location.threadIds?.includes(threadId)), visible, refresh);

  useEffect(() => {
    let current = true;
    if (!visible) return;
    const initialLocations = buildLibraryLocations(workspace, activeThreadId);
    setSnapshot(previous => previous.scope === scope
      ? { ...previous, loading: true }
      : { scope, locations: initialLocations, items: [], errors: [], truncated: false, loading: true });
    void (async () => {
      const result = await loadLibraryCatalogue(initialLocations, () => current);
      if (current) setSnapshot({ ...result, scope, locations: initialLocations, loading: false });
    })();
    return () => { current = false; };
  }, [scope, attempt, visible, workspace, activeThreadId]);

  useEffect(() => {
    if (!visible) return;
    const off = workspace.threads
      .filter(thread => thread.state === 'active')
      .map(thread => subscribeArtifactChanges(thread.id, refresh));
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      off.forEach(unsubscribe => unsubscribe());
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [visible, userId, workspace.threads, refresh]);

  const locations = hasSameScope ? snapshot.locations : visible ? catalogueLocations : [];
  const items = useMemo(() => {
    if (!hasSameScope) return [];
    const tabs = libraryOpenTabs(workspaceTabs, activeThreadId, workspaceTabsByThreadRef.current ?? {});
    return mergeLibraryTabs(snapshot.items, locations, tabs);
  }, [hasSameScope, snapshot.items, locations, workspaceTabs, activeThreadId, workspaceTabsByThreadRef]);

  return {
    locations,
    items,
    loading: visible && (!hasSameScope || snapshot.loading),
    errors: hasSameScope ? snapshot.errors : [],
    truncated: hasSameScope && snapshot.truncated,
    refresh,
  };
}
