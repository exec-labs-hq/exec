import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { openGoalTab } from '../../../entities/workspace-tab/model/goal-tabs.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { Thread, Workspace } from '../../../entities/workspace/model/workspace.js';
import type { OperationSnapshot } from '../../../platform/tauri/operations.js';
import type { GoalBoardItem } from '../model/goal-board.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;
type Rails = { sidebarOpen: boolean; filesPanelOpen: boolean };

interface OpenGoalInWorkspacePorts {
  workspace: { value: Workspace; setValue: Setter<Workspace>; activeThreadIdRef: { current: string | null } };
  tabs: {
    current: { current: WorkspaceTabsState };
    byThread: { current: Record<string, WorkspaceTabsState> };
    setCurrent: Setter<WorkspaceTabsState>;
  };
  projects: {
    latestRepositoryThread: (threads: Thread[], repositoryId: string, activeThreadId: string | null) => Thread | null;
    startThreadWorktree: (repositoryId: string, title: string) => Promise<OperationSnapshot<Thread>>;
    runOperation: <Result>(accepted: OperationSnapshot<Result>) => Promise<Result>;
  };
  navigation: {
    confirmLeave: () => Promise<boolean>;
    openThreadWorkspace: (threadId: string) => void;
    setRouteDirect: Setter<string>;
    setRailVisibility: Setter<Rails>;
  };
}

/** Opens one durable Goal in a repository workspace without a feature-specific binding. */
export function useOpenGoalInWorkspace(ports: OpenGoalInWorkspacePorts) {
  const openGoalInWorkspace = useCallback(async (
    item: GoalBoardItem,
    view: 'runs' | 'changes' = 'runs',
  ): Promise<boolean> => {
    const currentTab = ports.tabs.current.current.tabs.find(
      (candidate) => candidate.id === ports.tabs.current.current.activeId,
    );
    if (currentTab?.kind === 'goal' && currentTab.goalId !== item.goal.id && !(await ports.navigation.confirmLeave())) {
      return false;
    }

    const repository = ports.workspace.value.repositories.find(
      (candidate) => candidate.id === item.goal.repositoryId,
    );
    if (!repository) throw new Error('Open this Goal\'s repository in Exec, then try again.');

    const targetThreadId = item.latestRun?.threadId;
    let thread = targetThreadId
      ? ports.workspace.value.threads.find((candidate) => candidate.id === targetThreadId) ?? null
      : null;
    if (!thread) {
      thread = ports.projects.latestRepositoryThread(
        ports.workspace.value.threads,
        repository.id,
        ports.workspace.activeThreadIdRef.current,
      );
    }
    if (!thread) {
      thread = await ports.projects.runOperation(
        await ports.projects.startThreadWorktree(repository.id, item.goal.title),
      );
      ports.workspace.setValue((current) => ({ ...current, threads: [thread!, ...current.threads] }));
    }

    const base = thread.id === ports.workspace.activeThreadIdRef.current
      ? ports.tabs.current.current
      : ports.tabs.byThread.current[thread.id] ?? emptyWorkspaceTabs();
    const tabs = openGoalTab(base, {
      goalId: item.goal.id,
      planId: item.goal.planId,
      title: item.goal.title,
      view,
    });
    ports.tabs.byThread.current[thread.id] = tabs;
    if (thread.id === ports.workspace.activeThreadIdRef.current) {
      ports.tabs.setCurrent(tabs);
      ports.navigation.setRouteDirect('live');
    } else {
      ports.navigation.openThreadWorkspace(thread.id);
    }
    ports.navigation.setRailVisibility((current) => ({ ...current, filesPanelOpen: true }));
    return true;
  }, [ports]);

  return { openGoalInWorkspace };
}
