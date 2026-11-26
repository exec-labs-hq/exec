import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { addBoundHarnessChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import {
  loadStoredWorkspaceTabs,
  saveStoredWorkspaceTabs,
} from '../../../entities/workspace-tab/model/browser-storage.js';
import { MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from '../../../entities/workspace-tab/model/limits.js';
import { closeTab, emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { orchestrationThreadSessionSeen } from '../../orchestration/public.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;
export type BoundHarnessSession = { id: string; harnessId: string; modelId: string | null; planning?: boolean };

export interface UseWorkspaceTabsRuntimeOptions {
  navigation: {
    setRouteDirect: Setter<string>;
    setActiveTaskConversationId: Setter<string | null>;
  };
}

export interface WorkspaceTabsRuntime {
  activeThreadId: string | null;
  activeThreadIdRef: { current: string | null };
  openThreadWorkspace: (
    threadId: string,
    fresh?: boolean,
    boundSession?: BoundHarnessSession,
  ) => void;
  reconcileCanvasTabClose: (threadId: string | null, tab: CanvasWorkspaceTab) => boolean;
  backgroundTabsRevision: number;
  stageWorkspaceTabsForThread: (threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
  updateWorkspaceTabsForThread: (threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
  setActiveThreadId: Setter<string | null>;
  setWorkspaceTabs: Setter<WorkspaceTabsState>;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: { current: Record<string, WorkspaceTabsState> };
  workspaceTabsRef: { current: WorkspaceTabsState };
}

/** Owns active-thread tabs, their persisted cache, and their first render identity. */
export function useWorkspaceTabsRuntime({
  navigation,
}: UseWorkspaceTabsRuntimeOptions): WorkspaceTabsRuntime {
  const { setActiveTaskConversationId, setRouteDirect } = navigation;
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [workspaceTabs, setWorkspaceTabs] = useState(emptyWorkspaceTabs);
  const [backgroundTabsRevision, setBackgroundTabsRevision] = useState(0);
  const activeThreadIdRef = useRef<string | null>(null);
  const workspaceTabsRef = useRef(workspaceTabs);
  const workspaceTabsByThreadRef = useRef<Record<string, WorkspaceTabsState>>({});
  activeThreadIdRef.current = activeThreadId;
  workspaceTabsRef.current = workspaceTabs;

  useEffect(() => {
    if (!activeThreadId) return;
    const pruned = pruneWorkspaceTabs(workspaceTabs, MAX_WORKSPACE_TABS);
    workspaceTabsByThreadRef.current[activeThreadId] = pruned;
    saveStoredWorkspaceTabs(activeThreadId, pruned);
  }, [activeThreadId, workspaceTabs]);

  const openThreadWorkspace = useCallback((
    threadId: string,
    fresh = false,
    boundSession?: BoundHarnessSession,
  ): void => {
    const currentThreadId = activeThreadIdRef.current;
    if (currentThreadId && currentThreadId !== threadId) {
      const pruned = pruneWorkspaceTabs(workspaceTabsRef.current, MAX_WORKSPACE_TABS);
      workspaceTabsByThreadRef.current[currentThreadId] = pruned;
      saveStoredWorkspaceTabs(currentThreadId, pruned);
    }
    setActiveTaskConversationId(null);
    setActiveThreadId(threadId);
    // Opening a failed session is what clears its red icon. Opening only the
    // workspace never does: a live spinner stays a spinner.
    if (boundSession) void orchestrationThreadSessionSeen(threadId, boundSession.id).catch(() => undefined);
    const existing = workspaceTabsByThreadRef.current[threadId];
    const tabs = fresh
      ? emptyWorkspaceTabs()
      : existing ?? loadStoredWorkspaceTabs(threadId) ?? emptyWorkspaceTabs();
    workspaceTabsByThreadRef.current[threadId] = tabs;
    const openedTabs = !boundSession
      ? tabs
      : addBoundHarnessChat(tabs, {
        threadId,
        sessionId: boundSession.id,
        harnessId: boundSession.harnessId,
        selectedModelId: boundSession.modelId,
        ...(boundSession.planning ? { planning: true } : {}),
      });
    // Async completions must see the destination owner before React flushes this switch.
    activeThreadIdRef.current = threadId;
    workspaceTabsRef.current = openedTabs;
    setWorkspaceTabs(openedTabs);
    setRouteDirect('live');
  }, [setActiveTaskConversationId, setRouteDirect]);

  const reconcileCanvasTabClose = useCallback((threadId: string | null, tab: CanvasWorkspaceTab): boolean => {
    if (!threadId) return false;
    const active = activeThreadIdRef.current === threadId;
    const current = active ? workspaceTabsRef.current : workspaceTabsByThreadRef.current[threadId];
    if (!current?.tabs.some(candidate => candidate.id === tab.id && candidate.kind === 'canvas'
      && candidate.threadId === tab.threadId && candidate.projectId === tab.projectId && !candidate.detached)) return false;
    const closed = closeTab(current, tab.id);
    workspaceTabsByThreadRef.current[threadId] = closed;
    saveStoredWorkspaceTabs(threadId, closed);
    if (active) {
      workspaceTabsRef.current = closed;
      setWorkspaceTabs(closed);
    }
    return true;
  }, []);

  const updateWorkspaceTabsForThread = useCallback((threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState): void => {
    const active = activeThreadIdRef.current === threadId;
    const current = active ? workspaceTabsRef.current : workspaceTabsByThreadRef.current[threadId];
    if (!current) return;
    const next = update(current);
    if (next === current) return;
    workspaceTabsByThreadRef.current[threadId] = next;
    saveStoredWorkspaceTabs(threadId, next);
    if (active) {
      workspaceTabsRef.current = next;
      setWorkspaceTabs(next);
    }
  }, []);

  // Explicit admission may create a target's cache; ordinary updates still require an existing owner.
  const stageWorkspaceTabsForThread = useCallback((threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState): void => {
    const active = activeThreadIdRef.current === threadId;
    const current = active ? workspaceTabsRef.current
      : workspaceTabsByThreadRef.current[threadId] ?? loadStoredWorkspaceTabs(threadId) ?? emptyWorkspaceTabs();
    const next = update(current);
    workspaceTabsByThreadRef.current[threadId] = next;
    saveStoredWorkspaceTabs(threadId, next);
    if (active) {
      workspaceTabsRef.current = next;
      setWorkspaceTabs(next);
    } else setBackgroundTabsRevision(revision => revision + 1);
  }, []);

  return {
    activeThreadId,
    activeThreadIdRef,
    backgroundTabsRevision,
    stageWorkspaceTabsForThread,
    openThreadWorkspace,
    reconcileCanvasTabClose,
    updateWorkspaceTabsForThread,
    setActiveThreadId,
    setWorkspaceTabs,
    workspaceTabs,
    workspaceTabsByThreadRef,
    workspaceTabsRef,
  };
}
