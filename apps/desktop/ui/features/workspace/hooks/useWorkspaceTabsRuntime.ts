import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { addBoundHarnessChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import {
  loadStoredWorkspaceTabs,
  saveStoredWorkspaceTabs,
} from '../../../entities/workspace-tab/model/browser-storage.js';
import { MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from '../../../entities/workspace-tab/model/limits.js';
import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;
export type BoundHarnessSession = { id: string; harnessId: string; modelId: string | null };

export interface UseWorkspaceTabsRuntimeOptions {
  navigation: {
    setRouteDirect: Setter<string>;
    setActiveTaskConversationId: Setter<string | null>;
  };
  workspace: {
    setValue: Setter<Workspace>;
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
  setActiveThreadId: Setter<string | null>;
  setWorkspaceTabs: Setter<WorkspaceTabsState>;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: { current: Record<string, WorkspaceTabsState> };
  workspaceTabsRef: { current: WorkspaceTabsState };
}

/** Owns active-thread tabs, their persisted cache, and their first render identity. */
export function useWorkspaceTabsRuntime({
  navigation,
  workspace,
}: UseWorkspaceTabsRuntimeOptions): WorkspaceTabsRuntime {
  const { setActiveTaskConversationId, setRouteDirect } = navigation;
  const { setValue: setWorkspace } = workspace;
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [workspaceTabs, setWorkspaceTabs] = useState(emptyWorkspaceTabs);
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

  useEffect(() => {
    if (!activeThreadId) return;
    setWorkspace((current) => ({
      ...current,
      threads: current.threads.map((thread) => (
        thread.id === activeThreadId && thread.activity ? { ...thread, activity: false } : thread
      )),
    }));
  }, [activeThreadId, setWorkspace]);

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
      });
    setWorkspaceTabs(openedTabs);
    setRouteDirect('live');
  }, [setActiveTaskConversationId, setRouteDirect]);

  return {
    activeThreadId,
    activeThreadIdRef,
    openThreadWorkspace,
    setActiveThreadId,
    setWorkspaceTabs,
    workspaceTabs,
    workspaceTabsByThreadRef,
    workspaceTabsRef,
  };
}
