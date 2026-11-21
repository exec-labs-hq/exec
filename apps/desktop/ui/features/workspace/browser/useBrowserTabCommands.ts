import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { agentBrowserTab, newBrowserTab } from '../../../entities/workspace-tab/model/browser-tabs.js';
import { closeTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { BrowserWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceSplit } from '../tabs/model/selectWorkspaceLayout.js';
import {
  browserAgentTabs, browserClose, browserRelease, type AgentBrowserTab,
  onAgentBrowserTabClosed, onAgentBrowserTabOpened, onAgentBrowserTabReleased,
  onBrowserCloseRetry, onBrowserWindowChange,
} from '../../../platform/tauri/browser.js';
import { isTaskBrowserLabel } from './runtime/taskPageRetention.js';

// Native limits active agent pages to 24. Retaining the same number of
// release labels covers event reordering without retaining a label forever.
const MAX_PENDING_AGENT_RELEASES = 24;

function requestNativeClose(label: string): void {
  void browserClose(label).catch((error: unknown) => {
    console.error('[browser] native close will finish through bounded recovery:', error);
  });
}

type WorkspaceRailVisibility = { sidebarOpen: boolean; filesPanelOpen: boolean };

interface UseBrowserTabCommandsOptions {
  activeThreadId: string | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
  workspaceTabsByThreadRef?: { current: Record<string, WorkspaceTabsState> };
  /** The tab shown in the split pane now, if any. */
  shownSplitTabId?: string | null;
}

/**
 * Open the built-in browser as a right split that takes ~60% of the canvas.
 *
 * Every "New browser" opens its own tab, like a browser: all browser tabs share
 * the right pane's strip and the new one is shown. Agents open their own tabs
 * natively, one set per chat; each joins the strip in the background and is
 * shown only while no browser is showing, so an agent never replaces the page
 * in front of the person. The browser always lands on the right; the person's
 * existing work stays on the left and keeps focus, so opening a browser never
 * steals the active tab. Both outer rails collapse to give the page room - the
 * workspace toolbar can bring either rail back afterwards. When the workspace
 * is empty a fresh chat seeds the left pane, so the split has two real halves
 * instead of a stranded browser beside a blank gutter.
 *
 * The browser tab is minted before the state update so the split can target it
 * by id while the updater stays pure (Strict Mode may run it twice).
 */
export function useBrowserTabCommands({
  activeThreadId, setRouteDirect, setWorkspaceRailVisibility, setWorkspaceSplit,
  setWorkspaceTabs, workspaceTabsRef, workspaceTabsByThreadRef, shownSplitTabId = null,
}: UseBrowserTabCommandsOptions): { createBrowserTab: () => string; openBrowserUrl: (url: string) => string } {
  const shownTabIdRef = useRef(shownSplitTabId);
  const byThreadRef = useRef(workspaceTabsByThreadRef);
  byThreadRef.current = workspaceTabsByThreadRef;
  const releasedBeforeOpenRef = useRef(new Set<string>());
  // Pages owned by Personal work. Native holds their owner; here they only need to be ignored.
  const quietLabelsRef = useRef(new Set<string>());
  shownTabIdRef.current = shownSplitTabId;

  /** Add `browserTab` to the workspace, and show it in the right split when `show`. */
  const placeBrowserTab = useCallback((browserTab: BrowserWorkspaceTab, show: boolean): void => {
    const needsPrimary = (state: WorkspaceTabsState): boolean =>
      !state.activeId || !state.tabs.some((item) => item.kind !== 'browser' && item.kind !== 'canvas');
    const seed = needsPrimary(workspaceTabsRef.current)
      ? createUntitledChat(activeThreadId)
      : null;
    setWorkspaceTabs((current) => {
      if (current.tabs.some((tab) => tab.id === browserTab.id)) return current;
      const withLeft = seed && needsPrimary(current)
        ? { tabs: [...current.tabs, seed], activeId: seed.id }
        : current;
      // Keep the left pane's active tab; the browser opens beside it, unfocused.
      const leftActiveId = withLeft.activeId || browserTab.id;
      return { tabs: [...withLeft.tabs, browserTab], activeId: leftActiveId };
    });
    if (!show) return;
    setWorkspaceSplit({ tabId: browserTab.id, side: 'right', group: 'browser' });
    setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    setRouteDirect('live');
  }, [
    activeThreadId,
    setRouteDirect,
    setWorkspaceRailVisibility,
    setWorkspaceSplit,
    setWorkspaceTabs,
    workspaceTabsRef,
  ]);

  const createBrowserTab = useCallback((): string => {
    const browserTab = newBrowserTab();
    placeBrowserTab(browserTab, true);
    return browserTab.webviewLabel;
  }, [placeBrowserTab]);

  const openBrowserUrl = useCallback((url: string): string => {
    const trimmed = url.trim();
    if (!trimmed) return '';
    const existing = workspaceTabsRef.current.tabs.find(
      (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.url === trimmed,
    );
    if (existing) {
      setWorkspaceSplit({ tabId: existing.id, side: 'right', group: 'browser' });
      setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
      setRouteDirect('live');
      return existing.webviewLabel;
    }
    const browserTab = newBrowserTab(trimmed);
    placeBrowserTab(browserTab, true);
    return browserTab.webviewLabel;
  }, [placeBrowserTab, setRouteDirect, setWorkspaceRailVisibility, setWorkspaceSplit, workspaceTabsRef]);

  // Listener lifetimes must not follow render-time callback identities. In
  // particular, changing activeThreadId changes placement but must not leave a
  // native event between an old unlisten and a replacement subscription.
  const placeBrowserTabRef = useRef(placeBrowserTab);
  const setRouteDirectRef = useRef(setRouteDirect);
  const setWorkspaceTabsRef = useRef(setWorkspaceTabs);
  const workspaceTabsStateRef = useRef(workspaceTabsRef);
  placeBrowserTabRef.current = placeBrowserTab;
  setRouteDirectRef.current = setRouteDirect;
  setWorkspaceTabsRef.current = setWorkspaceTabs;
  workspaceTabsStateRef.current = workspaceTabsRef;

  useEffect(() => {
    let mounted = true;
    let unlistenOpened: (() => void) | undefined;
    let unlistenClosed: (() => void) | undefined;
    let unlistenReleased: (() => void) | undefined;
    let unlistenRetry: (() => void) | undefined;
    let unlistenWindow: (() => void) | undefined;
    const opened = ({ tabId, label, url, owner }: AgentBrowserTab): void => {
      if (owner) {
        // A background Task agent's page is metadata only: never a project tab, a split, or a reveal.
        // The person opens it explicitly from the Task's resources.
        const quiet = quietLabelsRef.current;
        if (!quiet.has(label) && quiet.size >= MAX_PENDING_AGENT_RELEASES) {
          const oldest = quiet.values().next().value;
          if (oldest) quiet.delete(oldest);
        }
        quiet.add(label);
        return;
      }
      const browserTab = agentBrowserTab(tabId, label, url);
      if (!browserTab) return;
      const releasedBeforeOpen = releasedBeforeOpenRef.current.delete(label);
      if (releasedBeforeOpen) {
        delete browserTab.agentOwned;
      }
      const { tabs } = workspaceTabsStateRef.current.current;
      const browserShowing = tabs.some((tab) => tab.kind === 'browser' && tab.id === shownTabIdRef.current);
      placeBrowserTabRef.current(browserTab, !browserShowing);
    };
    // The agent already closed the page; only its place in the strip remains.
    const closed = (label: string): void => {
      if (quietLabelsRef.current.delete(label)) return;
      const closed = workspaceTabsStateRef.current.current.tabs.find(
        (tab) => tab.kind === 'browser' && tab.webviewLabel === label,
      );
      if (closed) setWorkspaceTabsRef.current((current) => closeTab(current, closed.id));
    };
    const closeRetry = ({ label, owner, state }: { label: string; owner: string; state: string }): void => {
      if (state === 'retained') {
        const retained = workspaceTabsStateRef.current.current.tabs.some(
          (tab) => tab.kind === 'browser' && tab.webviewLabel === label,
        );
        console.error(
          retained
            ? '[browser] native close retries exhausted; the retained tab remains available to retry.'
            : '[browser] native close retries exhausted without a workspace tab owner.',
        );
        return;
      }
      if (owner !== 'tab-close' || state !== 'released') return;
      const closed = workspaceTabsStateRef.current.current.tabs.find(
        (tab) => tab.kind === 'browser' && tab.webviewLabel === label,
      );
      if (closed) setWorkspaceTabsRef.current((current) => closeTab(current, closed.id));
    };
    // Session end preserves a foreground page for the person. A hidden
    // background page is closed immediately through native retry ownership.
    const released = (label: string): void => {
      if (quietLabelsRef.current.delete(label)) return;
      const browserTab = workspaceTabsStateRef.current.current.tabs.find(
        (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.webviewLabel === label,
      );
      if (!browserTab) {
        const pending = releasedBeforeOpenRef.current;
        if (!pending.has(label) && pending.size >= MAX_PENDING_AGENT_RELEASES) {
          const oldest = pending.values().next().value;
          if (oldest) pending.delete(oldest);
        }
        pending.add(label);
      }
      setWorkspaceTabsRef.current((current) => {
        let changed = false;
        const tabs = current.tabs.map((tab) => {
          if (tab.kind !== 'browser' || tab.webviewLabel !== label || !tab.agentOwned) return tab;
          changed = true;
          const released = { ...tab };
          delete released.agentOwned;
          return released;
        });
        return changed ? { ...current, tabs } : current;
      });
    };
    // A tab keeps its place while its page is in its own window; returning flips
    // the flag, updates the address, and releases any page that is off screen.
    const windowChanged = (label: string, detached: boolean, page?: { url: string; title: string }): void => {
      const patch = (tab: WorkspaceTabsState['tabs'][number]) => (
        tab.kind === 'browser' && tab.webviewLabel === label ? { ...tab, detached, ...(page ?? {}) } : tab
      );
      const active = workspaceTabsStateRef.current.current;
      const owned = active.tabs.find((t): t is BrowserWorkspaceTab => t.kind === 'browser' && t.webviewLabel === label);
      let bgOwned: BrowserWorkspaceTab | undefined;
      for (const [id, state] of Object.entries(byThreadRef.current?.current ?? {})) {
        const hit = state.tabs.find((t): t is BrowserWorkspaceTab => t.kind === 'browser' && t.webviewLabel === label);
        if (hit) { bgOwned = hit; byThreadRef.current!.current[id] = { ...state, tabs: state.tabs.map(patch) }; }
      }
      if (!owned && !bgOwned) {
        if (!detached && !isTaskBrowserLabel(label) && !quietLabelsRef.current.has(label)) requestNativeClose(label);
        return;
      }
      if (owned) setWorkspaceTabsRef.current((current) => ({ ...current, tabs: current.tabs.map(patch) }));
      if (!detached) {
        const onScreen = owned !== undefined && (owned.id === shownTabIdRef.current || owned.id === active.activeId);
        if (!onScreen && !(owned ?? bgOwned)!.agentOwned) void browserRelease(label).catch(() => {});
        if (owned) setRouteDirectRef.current('live');
      }
    };
    void Promise.all([
      onAgentBrowserTabOpened(opened), onAgentBrowserTabClosed(closed), onAgentBrowserTabReleased(released),
      onBrowserCloseRetry(closeRetry), onBrowserWindowChange(windowChanged),
    ]).then(([openedStop, closedStop, releasedStop, retryStop, windowStop]) => {
      if (!mounted) { openedStop(); closedStop(); releasedStop(); retryStop(); windowStop(); return; }
      unlistenOpened = openedStop; unlistenClosed = closedStop; unlistenReleased = releasedStop;
      unlistenRetry = retryStop; unlistenWindow = windowStop;
      // Listeners stay live through render updates. Replaying this bounded
      // authoritative snapshot after they register covers tabs that opened
      // before the initial subscription.
      void browserAgentTabs().then((tabs) => {
        if (!mounted) return;
        const activeLabels = new Set<string>();
        tabs.forEach((tab) => {
          if (!agentBrowserTab(tab.tabId, tab.label, tab.url)) return;
          activeLabels.add(tab.label);
          opened(tab);
        });
        // The native ledger is authoritative only for agent ownership. A
        // missing label can be a release or close event from before its
        // listener was ready, so leave the person's tab in place and remove
        // only the stale agent marker.
        setWorkspaceTabsRef.current((current) => {
          let changed = false;
          const reconciled = current.tabs.map((tab) => {
            if (tab.kind !== 'browser' || !tab.agentOwned || activeLabels.has(tab.webviewLabel)) return tab;
            changed = true;
            const released = { ...tab };
            delete released.agentOwned;
            return released;
          });
          return changed ? { ...current, tabs: reconciled } : current;
        });
      }).catch((error: unknown) => {
        console.error('[browser] failed to reconcile native agent tabs:', error);
      });
    });
    return () => {
      mounted = false;
      unlistenOpened?.();
      unlistenClosed?.();
      unlistenReleased?.();
      unlistenRetry?.();
      unlistenWindow?.();
    };
  }, []);

  return { createBrowserTab, openBrowserUrl };
}
