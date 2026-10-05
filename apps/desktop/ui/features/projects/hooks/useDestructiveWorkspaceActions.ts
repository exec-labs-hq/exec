import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import { loadStoredWorkspaceTabs, removeStoredWorkspaceTabs, saveStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { archiveWorkspaceTabs } from '../../../entities/workspace-tab/model/archive-tabs.js';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { startArchiveThreadWorktree } from '../../../platform/tauri/projects/starts.js';
import { deleteRepository } from '../../../platform/tauri/projects/workspace.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;
type Release = 'refused' | 'unmounted' | 'unaffected';

export interface DestructiveWorkspaceActionsOptions {
  document: {
    settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
  };
  feedback: {
    setRepositoryFlowError: Setter<string | null>;
  };
  navigation: {
    confirmLeave: () => Promise<boolean>;
    navigate: (route: string) => void;
    setRouteDirect: (route: string) => void;
  };
  operations: {
    runOperation: <Result>(accepted: OperationSnapshot<Result>) => Promise<Result>;
  };
  terminal: {
    closeThread: (threadId: string) => Promise<void>;
  };
  voice: {
    release: () => Promise<void>;
    unbindConversation: (conversationId: string) => Promise<void>;
  };
  workspace: {
    activeThreadId: string | null;
    activeThreadIdRef: MutableRefObject<string | null>;
    setActiveThreadId: Setter<string | null>;
    setTabs: Setter<WorkspaceTabsState>;
    setValue: Setter<Workspace>;
    tabs: WorkspaceTabsState;
    tabsByThreadRef: MutableRefObject<Record<string, WorkspaceTabsState>>;
    tabsRef: MutableRefObject<WorkspaceTabsState>;
    value: Workspace;
  };
}

/**
 * Removes worktree-backed state only after document turns have settled and the
 * visible Goal surface has consented to leave. It owns archive and deletion
 * sequencing; root supplies its live state and external actions as narrow ports.
 */
export function useDestructiveWorkspaceActions({
  document,
  feedback,
  navigation,
  operations,
  terminal,
  voice,
  workspace,
}: DestructiveWorkspaceActionsOptions): {
  archiveThread: (threadId: string) => Promise<void>;
  deleteProject: (repositoryId: string) => Promise<void>;
} {
  const releaseDoomedWorktrees = useCallback(async (
    doomedThreadIds: ReadonlySet<string>,
  ): Promise<Release> => {
    if (!(await document.settleForThreads(doomedThreadIds))) {
      feedback.setRepositoryFlowError('An agent is still working in this workspace. Stop it and try again.');
      return 'refused';
    }
    const activeGoal = workspace.tabsRef.current.tabs.find(
      (tab) => tab.id === workspace.tabsRef.current.activeId && tab.kind === 'goal',
    );
    if (!activeGoal || !workspace.activeThreadIdRef.current || !doomedThreadIds.has(workspace.activeThreadIdRef.current)) {
      return 'unaffected';
    }
    if (!(await navigation.confirmLeave())) return 'refused';
    navigation.setRouteDirect('home');
    return 'unmounted';
  }, [document, feedback, navigation, workspace]);

  const archiveThread = useCallback(async (threadId: string): Promise<void> => {
    const thread = workspace.value.threads.find((item) => item.id === threadId);
    if (!thread) return;
    const release = await releaseDoomedWorktrees(new Set([threadId]));
    if (release === 'refused') return;
    try {
      const savedTabs = workspace.activeThreadIdRef.current === threadId
        ? workspace.tabsRef.current
        : workspace.tabsByThreadRef.current[threadId] ?? loadStoredWorkspaceTabs(threadId);
      const threadTabs = savedTabs?.tabs ?? [];
      const sessionIds = new Set(threadTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []));
      for (const conversationId of sessionIds) void voice.unbindConversation(conversationId);
      if (workspace.activeThreadId === threadId) void voice.release();

      await terminal.closeThread(threadId);
      await operations.runOperation(await startArchiveThreadWorktree(threadId));
      if (savedTabs) saveStoredWorkspaceTabs(threadId, archiveWorkspaceTabs(savedTabs));
      const remaining = workspace.value.threads.filter((item) => item.id !== threadId);
      workspace.setValue((current) => ({ ...current, threads: current.threads.filter((item) => item.id !== threadId) }));
      delete workspace.tabsByThreadRef.current[threadId];
      const repositoryHasThreadsLeft = remaining.some((item) => item.repositoryId === thread.repositoryId);
      if (workspace.activeThreadIdRef.current === threadId) {
        workspace.setActiveThreadId(null);
        workspace.setTabs(emptyWorkspaceTabs());
        navigation.navigate('home');
      }
      if (!repositoryHasThreadsLeft && release === 'unaffected') navigation.navigate('home');
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        feedback.setRepositoryFlowError(errorMessage(error, 'Could not archive this work tree. Try again.'));
      }
    }
  }, [feedback, navigation, operations, releaseDoomedWorktrees, terminal, voice, workspace]);

  const deleteProject = useCallback(async (repositoryId: string): Promise<void> => {
    if (!workspace.value.repositories.some((item) => item.id === repositoryId)) return;
    const removedThreadIds = new Set(
      workspace.value.threads
        .filter((thread) => thread.repositoryId === repositoryId)
        .map((thread) => thread.id),
    );
    if (await releaseDoomedWorktrees(removedThreadIds) === 'refused') return;
    try {
      for (const threadId of removedThreadIds) await terminal.closeThread(threadId);
      await deleteRepository(repositoryId);

      const repositoryTabs = [
        workspace.tabs,
        ...Object.entries(workspace.tabsByThreadRef.current)
          .filter(([threadId]) => removedThreadIds.has(threadId))
          .map(([, tabs]) => tabs),
      ].flatMap((tabs) => tabs.tabs);
      const sessionIds = new Set(repositoryTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []));
      for (const conversationId of sessionIds) void voice.unbindConversation(conversationId);
      void voice.release();
      for (const threadId of removedThreadIds) {
        delete workspace.tabsByThreadRef.current[threadId];
        removeStoredWorkspaceTabs(threadId);
      }

      workspace.setValue((current) => ({
        ...current,
        repositories: current.repositories.filter((item) => item.id !== repositoryId),
        threads: current.threads.filter((item) => item.repositoryId !== repositoryId),
      }));
      workspace.setActiveThreadId(null);
      workspace.setTabs(emptyWorkspaceTabs());
      navigation.setRouteDirect('home');
    } catch (error) {
      feedback.setRepositoryFlowError(errorMessage(error));
    }
  }, [feedback, navigation, releaseDoomedWorktrees, terminal, voice, workspace]);

  return { archiveThread, deleteProject };
}
