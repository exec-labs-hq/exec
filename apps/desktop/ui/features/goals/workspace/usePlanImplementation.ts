import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import { openGoalTab } from '../../../entities/workspace-tab/model/goal-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { Thread, Workspace } from '../../../entities/workspace/model/workspace.js';
import type { OperationSnapshot } from '../../../platform/tauri/operations.js';
import { goalRunStart } from '../api/goal-tab.js';
import type { PlanImplementationRequest } from '../model/implementation.js';
import { planMatchesRepository } from '../model/repository-match.js';

type Setter<Value> = Dispatch<SetStateAction<Value>>;

interface PlanImplementationPorts {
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
    openThreadWorkspace: (threadId: string) => void;
    setRouteDirect: Setter<string>;
  };
  feedback: { repositoryFlowBusy: boolean; setBusy: Setter<boolean> };
}

/** Starts a Plan-backed Goal Run without reviving plan-specific worktree state. */
export function usePlanImplementation(ports: PlanImplementationPorts) {
  const startingRef = useRef(false);
  const startPlanImplementation = useCallback(async (
    request: PlanImplementationRequest,
    goalId: string | null,
  ): Promise<void> => {
    if (startingRef.current || ports.feedback.repositoryFlowBusy) {
      throw new Error('Another workspace action is already in progress.');
    }
    if (!goalId) {
      throw new Error('Open a Goal for this plan before starting work.');
    }

    const repository = ports.workspace.value.repositories.find((candidate) => planMatchesRepository(request.plan, candidate));
    if (!repository) throw new Error("Open this plan's repository in Exec, then try again.");

    startingRef.current = true;
    ports.feedback.setBusy(true);
    try {
      let thread = ports.projects.latestRepositoryThread(
        ports.workspace.value.threads,
        repository.id,
        ports.workspace.activeThreadIdRef.current,
      );
      if (!thread) {
        thread = await ports.projects.runOperation(
          await ports.projects.startThreadWorktree(repository.id, request.plan.title),
        );
        ports.workspace.setValue((current) => ({ ...current, threads: [thread!, ...current.threads] }));
      }

      const result = await goalRunStart(goalId, crypto.randomUUID());
      if (!result.runId && result.reasonCode === 'no_active_repository_thread') {
        throw new Error('Open the repository workspace, then try again.');
      }

      const base = thread.id === ports.workspace.activeThreadIdRef.current
        ? ports.tabs.current.current
        : ports.tabs.byThread.current[thread.id] ?? emptyWorkspaceTabs();
      const tabs = openGoalTab(base, {
        goalId,
        planId: request.plan.id,
        title: request.plan.title,
        view: 'runs',
      });
      ports.tabs.byThread.current[thread.id] = tabs;
      if (thread.id === ports.workspace.activeThreadIdRef.current) {
        ports.tabs.setCurrent(tabs);
        ports.navigation.setRouteDirect('live');
      } else {
        ports.navigation.openThreadWorkspace(thread.id);
      }
    } finally {
      startingRef.current = false;
      ports.feedback.setBusy(false);
    }
  }, [ports]);

  return { startPlanImplementation };
}
