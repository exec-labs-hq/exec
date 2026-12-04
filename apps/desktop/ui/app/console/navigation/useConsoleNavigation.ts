import { useCallback, useEffect, useRef, useState } from 'react';

import { loadStoredWorkspaceTabs, saveStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from '../../../entities/workspace-tab/model/limits.js';
import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { useCoreEvent } from '../../../components/hooks/index.js';
import { routeForOssProviderKey } from '../../../features/settings/public.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { onOssOpenSettings } from '../../../platform/oss/oss-providers.js';
import { parseConsoleRoute, routeKeyFor, selectConsoleRoute, type ConsoleRoute } from '../model/route.js';
import { appendNavigationHistory, canGoBack, canGoForward, createNavigationHistory, nextNavigationHistory, previousNavigationHistory, type NavView } from './history.js';

type MutableRef<Value> = { current: Value };
type Setter<Value> = (next: Value | ((current: Value) => Value)) => void;

export interface ConsoleNavigation {
  canBack: boolean;
  canForward: boolean;
  closeSettings: () => void;
  goBack: () => void;
  goForward: () => void;
  goHomeForNewWork: (repositoryId?: string | null) => void;
  navigate: (target: string) => void;
  navigateAfterLeaveConfirmed: (target: string) => void;
  withLeaveGuard: (action: () => void) => void;
}

export interface UseConsoleNavigationOptions {
  activeThreadId: string | null;
  activeThreadIdRef: MutableRef<string | null>;
  confirmLeave: () => Promise<boolean>;
  openProfile: () => void;
  openThreadWorkspace: (threadId: string) => void;
  setActiveTaskConversationId: Setter<string | null>;
  setActiveThreadId: Setter<string | null>;
  setHomeComposerFocusRequest: Setter<number>;
  setHomeRepositoryId: Setter<string | null>;
  setHomeWorkMode: (mode: 'plan') => void;
  setRouteDirect: Setter<string>;
  setWorkspaceTabs: Setter<WorkspaceTabsState>;
  workspaceTabsByThreadRef: MutableRef<Record<string, WorkspaceTabsState>>;
  workspaceTabsRef: MutableRef<WorkspaceTabsState>;
}

/**
 * Owns every history transition for the fixed Console WebView.
 * Feature state enters only through injected callbacks and workspace-tab refs.
 */
export function useConsoleNavigation({
  activeThreadId,
  activeThreadIdRef,
  confirmLeave,
  openProfile,
  openThreadWorkspace,
  setActiveTaskConversationId,
  setActiveThreadId,
  setHomeComposerFocusRequest,
  setHomeRepositoryId,
  setHomeWorkMode,
  setRouteDirect,
  setWorkspaceTabs,
  workspaceTabsByThreadRef,
  workspaceTabsRef,
}: UseConsoleNavigationOptions): ConsoleNavigation {
  const historyRef = useRef(createNavigationHistory(activeThreadId));
  const [, setHistoryVersion] = useState(0);

  const applyView = useCallback((view: NavView) => {
    const currentThreadId = activeThreadIdRef.current;
    if (currentThreadId && currentThreadId !== view.threadId) {
      const pruned = pruneWorkspaceTabs(workspaceTabsRef.current, MAX_WORKSPACE_TABS);
      workspaceTabsByThreadRef.current[currentThreadId] = pruned;
      saveStoredWorkspaceTabs(currentThreadId, pruned);
    }
    if (view.threadId) setActiveTaskConversationId(null);
    activeThreadIdRef.current = view.threadId;
    setActiveThreadId(view.threadId);
    if (view.threadId) {
      const existing = workspaceTabsByThreadRef.current[view.threadId];
      const tabs = existing
        ?? loadStoredWorkspaceTabs(view.threadId)
        ?? emptyWorkspaceTabs();
      workspaceTabsByThreadRef.current[view.threadId] = tabs;
      setWorkspaceTabs(tabs);
    }
    setRouteDirect(view.route);
  }, [
    activeThreadIdRef,
    setActiveTaskConversationId,
    setActiveThreadId,
    setRouteDirect,
    setWorkspaceTabs,
    workspaceTabsByThreadRef,
    workspaceTabsRef,
  ]);

  const goHomeForNewWork = useCallback((repositoryId: string | null = null): void => {
    setHomeRepositoryId(repositoryId);
    setHomeWorkMode('plan');
    setHomeComposerFocusRequest((request) => request + 1);
    setActiveTaskConversationId(null);
    const view = { route: 'home', threadId: null };
    applyView(view);
    const history = historyRef.current;
    const nextHistory = appendNavigationHistory(history, view);
    if (nextHistory) {
      historyRef.current = nextHistory;
      setHistoryVersion((version) => version + 1);
    }
  }, [applyView, setActiveTaskConversationId, setHomeComposerFocusRequest, setHomeRepositoryId, setHomeWorkMode]);

  const withLeaveGuard = useCallback((action: () => void) => {
    void confirmLeave().then((mayLeave) => {
      if (mayLeave) action();
    });
  }, [confirmLeave]);

  const navigateNow = useCallback((parsed: ConsoleRoute) => {
    if (parsed.kind === 'profile') {
      openProfile();
      return;
    }
    if (parsed.kind === 'new-work') {
      goHomeForNewWork();
      return;
    }

    const history = historyRef.current;
    const current = history.stack[history.index] ?? { route: 'live', threadId: null };
    let view: NavView;
    if (parsed.kind === 'thread') {
      view = { route: 'live', threadId: parsed.threadId };
    } else if (parsed.kind === 'session') {
      view = { route: 'live', threadId: activeThreadIdRef.current };
    } else {
      view = { route: routeKeyFor(parsed), threadId: activeThreadIdRef.current };
    }
    if (parsed.kind === 'thread' && view.threadId) {
      activeThreadIdRef.current = view.threadId;
      openThreadWorkspace(view.threadId);
    } else {
      applyView(view);
    }
    if (view.route !== current.route || view.threadId !== current.threadId) {
      const nextHistory = appendNavigationHistory(history, view);
      if (!nextHistory) return;
      historyRef.current = nextHistory;
      setHistoryVersion((version) => version + 1);
    }
  }, [applyView, goHomeForNewWork, openProfile, openThreadWorkspace]);

  const navigate = useCallback((target: string) => {
    const parsed = parseConsoleRoute(target);
    if (parsed.kind === 'profile') {
      navigateNow(parsed);
      return;
    }
    withLeaveGuard(() => navigateNow(parsed));
  }, [navigateNow, withLeaveGuard]);

  /** Use only after the caller has settled the active surface's leave guard. */
  const navigateAfterLeaveConfirmed = useCallback((target: string) => {
    navigateNow(parseConsoleRoute(target));
  }, [navigateNow]);

  const goBack = useCallback(() => {
    withLeaveGuard(() => {
      const previous = previousNavigationHistory(historyRef.current);
      if (!previous) return;
      historyRef.current = previous.history;
      applyView(previous.view);
      setHistoryVersion((version) => version + 1);
    });
  }, [applyView, withLeaveGuard]);

  const goForward = useCallback(() => {
    withLeaveGuard(() => {
      const next = nextNavigationHistory(historyRef.current);
      if (!next) return;
      historyRef.current = next.history;
      applyView(next.view);
      setHistoryVersion((version) => version + 1);
    });
  }, [applyView, withLeaveGuard]);

  const activeHistory = historyRef.current;
  const canBack = canGoBack(activeHistory);
  const canForward = canGoForward(activeHistory);
  const closeSettings = useCallback(() => {
    withLeaveGuard(() => {
      const history = historyRef.current;
      for (let idx = history.index - 1; idx >= 0; idx -= 1) {
        const candidate = history.stack[idx]!;
        if (!selectConsoleRoute(candidate.route, {}).isSettingsRoute) {
          historyRef.current = { ...history, index: idx };
          applyView(candidate);
          setHistoryVersion((version) => version + 1);
          return;
        }
      }
      navigateNow(parseConsoleRoute('home'));
    });
  }, [applyView, navigateNow, withLeaveGuard]);

  useCoreEvent('console:navigate', (payload) => navigate(payload.page));
  const oss = isOssMode();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => {
    if (!oss) return undefined;
    let active = true;
    const off = onOssOpenSettings((payload) => {
      if (!active) return;
      const section = typeof payload?.section === 'string' ? payload.section.trim() : '';
      if (section && section !== 'general') {
        navigateRef.current(`settings:${section}`);
      } else {
        const provider = payload?.provider;
        navigateRef.current(provider === 'gemini' || provider === 'openrouter' ? routeForOssProviderKey(provider) : 'settings');
      }
    });
    return () => {
      active = false;
      void off.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [oss]);

  return { canBack, canForward, closeSettings, goBack, goForward, goHomeForNewWork, navigate, navigateAfterLeaveConfirmed, withLeaveGuard };
}
