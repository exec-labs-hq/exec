import { useCallback, useContext, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { isEditorSurface, updateCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { on } from '../../../platform/tauri/events.js';
import {
  studioPopoutOpen,
  studioPopoutRequestReturn,
} from '../../../platform/tauri/studio/popout.js';
import { encodePopoutPayload } from './popout-payload.js';
import { StudioAccountContext } from './account-context.js';
import { useStudioWorkspace } from './workspace-context.js';

interface Options {
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
  /** The project host shows its live view when a canvas returns. A task host omits it and never navigates. */
  setRouteDirect?: (route: string) => void;
  onError: (message: string) => void;
}

const OPEN_FAILED = 'Canvas could not be opened in a new window. Try again.';
const RETURN_FAILED = 'Canvas could not be brought back. Try again.';

function setDetached(tabId: string, detached: boolean) {
  return (state: WorkspaceTabsState): WorkspaceTabsState => {
    let changed = false;
    const tabs = state.tabs.map((tab) => {
      if (tab.kind !== 'canvas' || tab.id !== tabId || Boolean(tab.detached) === detached) return tab;
      changed = true;
      const { detached: _previous, ...rest } = tab;
      return detached ? { ...rest, detached } : rest;
    });
    return changed ? { ...state, tabs } : state;
  };
}

/**
 * Console side of a canvas window.
 *
 * Popping out hands the project over: the pane unmounts, this window's session
 * closes, and only then does the new window admit it, so one window ever holds
 * the project. The tab keeps its place and is marked `detached` meanwhile. The
 * window reports renames and saves here, and returning clears the mark, which
 * remounts the pane and admits the project again.
 */
export function useCanvasPopoutHost(options: Options) {
  const owner = useStudioWorkspace();
  const accountKey = useContext(StudioAccountContext);
  const latest = useRef(options);
  latest.current = options;
  const moving = useRef(new Set<string>());

  useEffect(() => {
    let mounted = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => (mounted ? void stops.push(stop) : stop());
    // Every host hears every window's events; only the host that owns the tab may act on one.
    const owns = (tabId: string) => latest.current.workspaceTabsRef.current.tabs.some((tab) => tab.kind === 'canvas' && tab.id === tabId);
    void on('studio://popout-returned', ({ tabId }) => {
      if (!owns(tabId)) return;
      latest.current.setWorkspaceTabs(setDetached(tabId, false));
      latest.current.setRouteDirect?.('live');
    }).then(keep).catch(() => undefined);
    void on('studio://popout-tab-change', ({ tabId, ...change }) => {
      if (!owns(tabId)) return;
      latest.current.setWorkspaceTabs((state) => updateCanvasTab(state, tabId, change));
    }).then(keep).catch(() => undefined);
    return () => {
      mounted = false;
      stops.forEach((stop) => stop());
    };
  }, []);

  const popOutCanvasTab = useCallback(async (tabId: string): Promise<void> => {
    const tab = latest.current.workspaceTabsRef.current.tabs.find(
      (item): item is CanvasWorkspaceTab => item.kind === 'canvas' && item.id === tabId,
    );
    if (!tab || isEditorSurface(tab) || tab.detached || moving.current.has(tabId)) return;
    if (!accountKey) {
      latest.current.onError(OPEN_FAILED);
      return;
    }
    moving.current.add(tabId);
    // Unmount the pane first so nothing renders a session that is about to close.
    latest.current.setWorkspaceTabs(setDetached(tabId, true));
    try {
      if (!(await owner.closeTab(tabId))) throw new Error('canvas session did not close');
      await studioPopoutOpen(tabId, encodePopoutPayload(tab, accountKey));
    } catch {
      latest.current.setWorkspaceTabs(setDetached(tabId, false));
      latest.current.onError(OPEN_FAILED);
    } finally {
      moving.current.delete(tabId);
    }
  }, [accountKey, owner]);

  const returnCanvasTab = useCallback(async (tabId: string): Promise<void> => {
    try {
      await studioPopoutRequestReturn(tabId);
    } catch {
      latest.current.onError(RETURN_FAILED);
    }
  }, []);

  return { popOutCanvasTab, returnCanvasTab };
}
