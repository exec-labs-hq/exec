import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { newBrowserTab } from '../../../entities/workspace-tab/model/browser-tabs.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { BrowserWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import {
  browserClose,
  onBrowserOpenRequest,
  onBrowserWindowChange,
} from '../../../platform/tauri/browser.js';

type WorkspaceSplit = {
  tabId: string;
  side: 'left' | 'right';
  group?: 'browser';
};

type WorkspaceRailVisibility = {
  sidebarOpen: boolean;
  filesPanelOpen: boolean;
};

interface UseBrowserTabCommandsOptions {
  activeThreadId: string | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
  /** The tab shown in the split pane now, if any. */
  shownSplitTabId?: string | null;
}

/** The browser tab an agent drives: the one shown beside the work, else the newest. */
function sharedBrowserTab(tabs: readonly WorkspaceTab[], shownTabId: string | null): BrowserWorkspaceTab | null {
  const browsers = tabs.filter((tab): tab is BrowserWorkspaceTab => tab.kind === 'browser');
  return browsers.find((tab) => tab.id === shownTabId) ?? browsers[browsers.length - 1] ?? null;
}

/**
 * Open the built-in browser as a right split that takes ~60% of the canvas.
 *
 * Every "New browser" opens its own tab, like a browser: all browser tabs share
 * the right pane's strip and the new one is shown. An agent's open request
 * reuses the browser tab shown on the right instead, as agents drive one shared
 * tab. The browser always lands on the right; the person's existing work stays on
 * the left and keeps focus, so opening a browser never steals the active tab.
 * Both outer rails collapse to give the page room - the workspace toolbar can
 * bring either rail back afterwards. When the workspace is empty a fresh chat
 * seeds the left pane, so the split has two real halves instead of a stranded
 * browser beside a blank gutter.
 *
 * The browser tab is minted before the state update so the split can target it
 * by id while the updater stays pure (Strict Mode may run it twice).
 */
export function useBrowserTabCommands({
  activeThreadId,
  setRouteDirect,
  setWorkspaceRailVisibility,
  setWorkspaceSplit,
  setWorkspaceTabs,
  workspaceTabsRef,
  shownSplitTabId = null,
}: UseBrowserTabCommandsOptions): { createBrowserTab: (openRequestId?: string, url?: string) => string } {
  const shownTabIdRef = useRef(shownSplitTabId);
  shownTabIdRef.current = shownSplitTabId;
  const createBrowserTab = useCallback((openRequestId?: string, url?: string): string => {
    const existing = openRequestId ? sharedBrowserTab(workspaceTabsRef.current.tabs, shownTabIdRef.current) : null;
    if (existing) {
      setWorkspaceSplit({ tabId: existing.id, side: 'right', group: 'browser' });
      setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
      setRouteDirect('live');
      if (openRequestId || url) {
        setWorkspaceTabs((current) => ({
          ...current,
          tabs: current.tabs.map((tab) => {
            if (tab.id !== existing.id) return tab;
            return {
              ...tab,
              ...(openRequestId ? { mcpOpenRequestId: openRequestId } : {}),
              ...(url ? { url, title: url } : {}),
            };
          }),
        }));
      }
      return existing.webviewLabel;
    }

    const browserTab = newBrowserTab(openRequestId, url);
    const seed = workspaceTabsRef.current.tabs.length === 0
      ? createUntitledChat(activeThreadId)
      : null;

    setWorkspaceTabs((current) => {
      const withLeft = seed && current.tabs.length === 0
        ? { tabs: [seed], activeId: seed.id }
        : current;
      // Keep the left pane's active tab; the browser opens beside it, unfocused.
      const leftActiveId = withLeft.activeId || browserTab.id;
      return { tabs: [...withLeft.tabs, browserTab], activeId: leftActiveId };
    });

    setWorkspaceSplit({ tabId: browserTab.id, side: 'right', group: 'browser' });
    setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    setRouteDirect('live');
    return browserTab.webviewLabel;
  }, [
    activeThreadId,
    setRouteDirect,
    setWorkspaceRailVisibility,
    setWorkspaceSplit,
    setWorkspaceTabs,
    workspaceTabsRef,
  ]);

  useEffect(() => {
    let mounted = true;
    let unlistenOpen: (() => void) | undefined;
    let unlistenWindow: (() => void) | undefined;
    void onBrowserOpenRequest((requestId) => {
      createBrowserTab(requestId);
    }).then((stop) => {
      if (mounted) unlistenOpen = stop;
      else stop();
    });
    // A tab keeps its place while its page is in its own window; returning only
    // flips the flag, so the workspace comes back exactly as it was left.
    void onBrowserWindowChange((label, detached) => {
      const owned = workspaceTabsRef.current.tabs.some(
        (tab) => tab.kind === 'browser' && tab.webviewLabel === label,
      );
      if (!owned) {
        // No tab to return to: never strand a hidden page in the window.
        if (!detached) void browserClose(label).catch(() => {});
        return;
      }
      setWorkspaceTabs((current) => ({
        ...current,
        tabs: current.tabs.map((tab) => (
          tab.kind === 'browser' && tab.webviewLabel === label ? { ...tab, detached } : tab
        )),
      }));
      if (!detached) setRouteDirect('live');
    }).then((stop) => {
      if (mounted) unlistenWindow = stop;
      else stop();
    });
    return () => {
      mounted = false;
      unlistenOpen?.();
      unlistenWindow?.();
    };
  }, [createBrowserTab, setRouteDirect, setWorkspaceTabs, workspaceTabsRef]);

  return { createBrowserTab };
}

