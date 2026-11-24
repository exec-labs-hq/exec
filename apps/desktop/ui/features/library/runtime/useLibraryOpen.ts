import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { newBrowserTab } from '../../../entities/workspace-tab/model/browser-tabs.js';
import type { BrowserWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { mergeWorkspaceSplit, type WorkspaceSplit, type WorkspaceRailVisibility } from '../../workspace/public.js';
import type { LibraryItem, LibraryLocation } from '../model/types.js';
import { placeLibraryTab } from '../model/place-tab.js';
import { resolveLibraryTab } from './resolve-library-tab.js';

export interface LibraryOpenPorts {
  recordThreadUse?: (threadId: string) => Promise<void>;
  userId: string | null;
  route: string;
  activeThreadIdRef: { current: string | null };
  workspaceTabsRef: { current: WorkspaceTabsState };
  workspaceTabsByThreadRef: { current: Record<string, WorkspaceTabsState> };
  workspaceSplit?: WorkspaceSplit | null;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  confirmLeave: () => Promise<boolean>;
  navigateAfterLeaveConfirmed: (route: string) => void;
  pinCanvas: (tabId: string) => void;
  returnCanvasTab: (tabId: string) => Promise<void>;
}

function destinationIsVisible(ports: LibraryOpenPorts, userId: string | null, threadId: string): boolean {
  return ports.userId === userId && ports.route === 'live' && ports.activeThreadIdRef.current === threadId;
}

const MISSING_ITEM_MESSAGE = 'This item is no longer on disk. Refresh the library and try again.';
const NO_WORKSPACE_MESSAGE = 'Open a workspace in this project before opening its files.';

/** Native lookups finish before ownership changes; no command captures the previous worktree. */
export function useLibraryOpen(ports: LibraryOpenPorts) {
  const latest = useRef(ports);
  latest.current = ports;
  const request = useRef<symbol | null>(null);
  const scope = useRef({ userId: ports.userId, route: ports.route });
  if (scope.current.userId !== ports.userId || scope.current.route !== ports.route) {
    scope.current = { userId: ports.userId, route: ports.route };
    request.current = null;
  }
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current = null; };
  }, []);
  type Scope = typeof scope.current;
  const [opening, setOpening] = useState<{ id: string; scope: Scope } | null>(null);
  const [failure, setFailure] = useState<{ message: string; scope: Scope } | null>(null);

  const open = useCallback(async (item: LibraryItem, location: LibraryLocation): Promise<void> => {
    if (request.current || latest.current.route !== 'library' || !latest.current.userId
      || item.locationKey !== location.key) return;
    if (item.missing) {
      setFailure({ message: MISSING_ITEM_MESSAGE, scope: scope.current });
      return;
    }
    const ticket = Symbol('library-open');
    request.current = ticket;
    const userId = latest.current.userId;
    const capturedScope = scope.current;
    const current = () => mounted.current && request.current === ticket && scope.current === capturedScope;
    setOpening({ id: item.id, scope: capturedScope });
    setFailure(null);
    try {
      if (!(await latest.current.confirmLeave()) || !current()) return;
      const ownerId = item.ownerThreadId ?? location.threadId;
      if (!ownerId) {
        setFailure({ message: NO_WORKSPACE_MESSAGE, scope: capturedScope });
        return;
      }
      const p = latest.current;
      const cached = p.activeThreadIdRef.current === ownerId
        ? p.workspaceTabsRef.current
        : p.workspaceTabsByThreadRef.current[ownerId];
      const existing = cached?.tabs.find(tab => tab.id === item.tabId);
      const unloaded = (existing?.kind === 'edit' && existing.content === null)
        || (existing?.kind === 'markdown' && existing.path !== null && existing.metadata === null);
      const tab = existing && !unloaded ? existing : await resolveLibraryTab(item, ownerId);
      if (!current()) return;
      await latest.current.recordThreadUse?.(ownerId);
      if (!current()) return;
      const destination = latest.current;
      const sameThread = destination.activeThreadIdRef.current === ownerId;
      const previousSplit = sameThread ? destination.workspaceSplit ?? null : null;
      const splitTabIds = previousSplit
        ? new Set([previousSplit.tabId, ...(previousSplit.tabIds ?? [])])
        : undefined;
      destination.navigateAfterLeaveConfirmed(`thread:${ownerId}`);
      if (destination.activeThreadIdRef.current !== ownerId) return;
      const placed = placeLibraryTab(destination.workspaceTabsRef.current, tab, ownerId, splitTabIds);
      destination.workspaceTabsRef.current = placed.state;
      destination.workspaceTabsByThreadRef.current[ownerId] = placed.state;
      destination.setWorkspaceTabs(placed.state);
      const existingGroupTab = placed.state.tabs.find(
        (candidate): candidate is Extract<typeof candidate, { kind: 'canvas' | 'artifact' | 'browser' }> =>
          candidate.kind === 'canvas' || candidate.kind === 'artifact' || candidate.kind === 'browser',
      );
      const group = tab.kind === 'canvas'
        ? 'canvas' as const
        : tab.kind === 'artifact'
          ? 'artifact' as const
          : existingGroupTab?.kind;
      const nextSplit: WorkspaceSplit = {
        tabId: placed.tabId,
        side: 'right',
        ...(group ? { group } : {}),
      };
      destination.setWorkspaceSplit(
        previousSplit ? mergeWorkspaceSplit(previousSplit, nextSplit) : nextSplit,
      );
      destination.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
      if (tab.kind === 'canvas') {
        if (tab.detached) {
          await destination.returnCanvasTab(tab.id);
          if (!mounted.current || !destinationIsVisible(latest.current, userId, ownerId)) return;
        }
        destination.pinCanvas(placed.tabId);
      }
    } catch {
      if (current()) {
        setFailure({
          message: 'This item could not be opened. Refresh the library and try again.',
          scope: capturedScope,
        });
      }
    } finally {
      if (request.current === ticket) {
        request.current = null;
        setOpening(null);
      }
    }
  }, []);

  const openBrowserUrl = useCallback(async (item: LibraryItem, location: LibraryLocation, url: string): Promise<void> => {
    const trimmed = url.trim();
    if (!trimmed || request.current || latest.current.route !== 'library' || !latest.current.userId
      || item.locationKey !== location.key) return;
    if (item.missing) {
      setFailure({ message: MISSING_ITEM_MESSAGE, scope: scope.current });
      return;
    }
    const ownerId = item.ownerThreadId ?? location.threadId;
    if (!ownerId) {
      setFailure({ message: NO_WORKSPACE_MESSAGE, scope: scope.current });
      return;
    }
    const ticket = Symbol('library-open-browser');
    request.current = ticket;
    const capturedScope = scope.current;
    const current = () => mounted.current && request.current === ticket && scope.current === capturedScope;
    try {
      if (!(await latest.current.confirmLeave()) || !current()) return;
      await latest.current.recordThreadUse?.(ownerId);
      if (!current()) return;
      const destination = latest.current;
      const sameThread = destination.activeThreadIdRef.current === ownerId;
      const previousSplit = sameThread ? destination.workspaceSplit ?? null : null;
      const splitTabIds = previousSplit
        ? new Set([previousSplit.tabId, ...(previousSplit.tabIds ?? [])])
        : undefined;
      destination.navigateAfterLeaveConfirmed(`thread:${ownerId}`);
      if (destination.activeThreadIdRef.current !== ownerId) return;
      const cached = destination.workspaceTabsRef.current;
      const existing = cached.tabs.find(
        (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.url === trimmed,
      );
      const tab = existing ?? newBrowserTab(trimmed);
      const placed = placeLibraryTab(destination.workspaceTabsRef.current, tab, ownerId, splitTabIds);
      destination.workspaceTabsRef.current = placed.state;
      destination.workspaceTabsByThreadRef.current[ownerId] = placed.state;
      destination.setWorkspaceTabs(placed.state);
      const nextSplit: WorkspaceSplit = {
        tabId: placed.tabId,
        side: 'right',
        group: 'browser',
      };
      destination.setWorkspaceSplit(
        previousSplit ? mergeWorkspaceSplit(previousSplit, nextSplit) : nextSplit,
      );
      destination.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    } catch {
      if (current()) {
        setFailure({
          message: 'This link could not be opened. Refresh the library and try again.',
          scope: capturedScope,
        });
      }
    } finally {
      if (request.current === ticket) {
        request.current = null;
      }
    }
  }, []);

  return {
    open,
    openBrowserUrl,
    openingId: opening?.scope === scope.current ? opening.id : null,
    error: failure?.scope === scope.current ? failure.message : null,
  };
}
