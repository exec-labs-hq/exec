import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';

import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { closeTab, emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import { loadStoredWorkspaceTabs, removeStoredWorkspaceTabs, saveStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { archiveWorkspaceTabs } from '../../../entities/workspace-tab/model/archive-tabs.js';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import { startArchiveThreadWorktree } from '../../../platform/tauri/projects/starts.js';
import { deleteRepository } from '../../../platform/tauri/projects/workspace.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;

export interface DestructiveWorkspaceActionsOptions {
  document: {
    settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
  };
  feedback: {
    setRepositoryFlowError: Setter<string | null>;
  };
  navigation: {
    goHomeForNewWork: () => void;
  };
  operations: {
    runOperation: <Result>(accepted: OperationSnapshot<Result>) => Promise<Result>;
  };
  terminal: {
    closeThread: (threadId: string) => Promise<void>;
    suspendThread: (threadId: string) => () => void;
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
 * workspace can be released safely. It owns archive and deletion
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
  ): Promise<boolean> => {
    if (!(await document.settleForThreads(doomedThreadIds))) {
      feedback.setRepositoryFlowError('An agent is still working in this workspace. Stop it and try again.');
      return false;
    }
    return true;
  }, [document, feedback]);

  const detachTerminals = useCallback((threadIds: ReadonlySet<string>): void => {
    const detach = (state: WorkspaceTabsState): WorkspaceTabsState => state.tabs.reduce((current, tab) =>
      tab.kind === 'terminal' && threadIds.has(tab.threadId) ? closeTab(current, tab.id) : current, state);
    for (const threadId of threadIds) {
      const cached = workspace.tabsByThreadRef.current[threadId];
      if (cached) workspace.tabsByThreadRef.current[threadId] = detach(cached);
    }
    // Layout cleanup must release pane and tab references before xterm disposal.
    flushSync(() => workspace.setTabs((current) => {
      const detached = detach(current);
      // Cached background tabs also participate in terminal retention.
      return detached === current ? { ...current, tabs: [...current.tabs] } : detached;
    }));
  }, [workspace]);

  const archiveThread = useCallback(async (threadId: string): Promise<void> => {
    const thread = workspace.value.threads.find((item) => item.id === threadId);
    if (!thread) return;
    if (!(await releaseDoomedWorktrees(new Set([threadId])))) return;
    const resumeTerminal = terminal.suspendThread(threadId);
    try {
      const savedTabs = workspace.activeThreadIdRef.current === threadId
        ? workspace.tabsRef.current
        : workspace.tabsByThreadRef.current[threadId] ?? loadStoredWorkspaceTabs(threadId);
      const threadTabs = savedTabs?.tabs ?? [];
      const sessionIds = new Set(threadTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []));
      for (const conversationId of sessionIds) void voice.unbindConversation(conversationId).catch(() => undefined);
      if (workspace.activeThreadIdRef.current === threadId) void voice.release().catch(() => undefined);

      detachTerminals(new Set([threadId]));
      await terminal.closeThread(threadId);
      await operations.runOperation(await startArchiveThreadWorktree(threadId));
      if (savedTabs) saveStoredWorkspaceTabs(threadId, archiveWorkspaceTabs(savedTabs));
      workspace.setValue((current) => ({ ...current, threads: current.threads.filter((item) => item.id !== threadId) }));
      delete workspace.tabsByThreadRef.current[threadId];
      if (workspace.activeThreadIdRef.current === threadId) {
        workspace.activeThreadIdRef.current = null;
        flushSync(() => {
          workspace.setActiveThreadId(null);
          workspace.setTabs(emptyWorkspaceTabs());
        });
        navigation.goHomeForNewWork();
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) {
        feedback.setRepositoryFlowError(errorMessage(error, 'Could not archive this work tree. Try again.'));
      }
    } finally {
      resumeTerminal();
    }
  }, [detachTerminals, feedback, navigation, operations, releaseDoomedWorktrees, terminal, voice, workspace]);

  const deleteProject = useCallback(async (repositoryId: string): Promise<void> => {
    if (!workspace.value.repositories.some((item) => item.id === repositoryId)) return;
    const removedThreadIds = new Set(
      workspace.value.threads
        .filter((thread) => thread.repositoryId === repositoryId)
        .map((thread) => thread.id),
    );
    if (!(await releaseDoomedWorktrees(removedThreadIds))) return;
    const resumeTerminals = [...removedThreadIds].map(threadId => terminal.suspendThread(threadId));
    try {
      const repositoryTabs = [
        ...(workspace.activeThreadIdRef.current && removedThreadIds.has(workspace.activeThreadIdRef.current)
          ? [workspace.tabsRef.current] : []),
        ...Object.entries(workspace.tabsByThreadRef.current)
          .filter(([threadId]) => removedThreadIds.has(threadId))
          .map(([, tabs]) => tabs),
      ].flatMap((tabs) => tabs.tabs);
      detachTerminals(removedThreadIds);
      for (const threadId of removedThreadIds) await terminal.closeThread(threadId);
      await deleteRepository(repositoryId);

      const sessionIds = new Set(repositoryTabs.flatMap((tab) => tab.kind === 'chat' && tab.sessionId ? [tab.sessionId] : []));
      for (const conversationId of sessionIds) void voice.unbindConversation(conversationId).catch(() => undefined);
      for (const threadId of removedThreadIds) {
        delete workspace.tabsByThreadRef.current[threadId];
        removeStoredWorkspaceTabs(threadId);
      }

      workspace.setValue((current) => ({
        ...current,
        repositories: current.repositories.filter((item) => item.id !== repositoryId),
        threads: current.threads.filter((item) => item.repositoryId !== repositoryId),
      }));
      if (workspace.activeThreadIdRef.current && removedThreadIds.has(workspace.activeThreadIdRef.current)) {
        void voice.release().catch(() => undefined);
        workspace.activeThreadIdRef.current = null;
        flushSync(() => {
          workspace.setActiveThreadId(null);
          workspace.setTabs(emptyWorkspaceTabs());
        });
        navigation.goHomeForNewWork();
      }
    } catch (error) {
      feedback.setRepositoryFlowError(errorMessage(error));
    } finally {
      for (const resume of resumeTerminals) resume();
    }
  }, [detachTerminals, feedback, navigation, releaseDoomedWorktrees, terminal, voice, workspace]);

  return { archiveThread, deleteProject };
}
