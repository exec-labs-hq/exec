import { useCallback, type Dispatch, type SetStateAction } from "react";
import { emptyWorkspaceTabs } from "../../../entities/workspace-tab/model/state.js";
import { openPlanTab } from "../../../entities/workspace-tab/model/plan-tabs.js";
import type { WorkspaceTabsState } from "../../../entities/workspace-tab/model/state.js";
import type { Thread, Workspace } from "../../../entities/workspace/model/workspace.js";
import type { OperationSnapshot } from "../../../platform/tauri/operations.js";
import { planMatchesRepository } from "../model/repository-match.js";
import type { CadenceContextValue } from "../model/runtime.js";

type Setter<Value> = Dispatch<SetStateAction<Value>>;
type Rails = { sidebarOpen: boolean; filesPanelOpen: boolean };

interface OpenPlanInWorkspacePorts {
  plans: Pick<CadenceContextValue, "plans" | "bindPlanWorktree" | "getPlanBinding">;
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
    navigateAfterLeaveConfirmed: (route: string) => void;
    openThreadWorkspace: (threadId: string) => void;
    setRouteDirect: Setter<string>;
    setRailVisibility: Setter<Rails>;
  };
}

/** Opens a cloud plan in the matched local workspace or its isolated archived surface. */
export function useOpenPlanInWorkspace(ports: OpenPlanInWorkspacePorts) {
  const openPlanInWorkspace = useCallback(async (planId: string): Promise<boolean> => {
    const currentTab = ports.tabs.current.current.tabs.find(
      (candidate) => candidate.id === ports.tabs.current.current.activeId,
    );
    if (currentTab?.kind === "plan" && currentTab.planId !== planId && !(await ports.navigation.confirmLeave())) {
      return false;
    }
    const plan = ports.plans.plans.find((candidate) => candidate.id === planId);
    if (!plan) return false;
    const repository = ports.workspace.value.repositories.find((candidate) => planMatchesRepository(plan, candidate));
    if (!repository) {
      ports.navigation.navigateAfterLeaveConfirmed(`archived-plan:${planId}`);
      return true;
    }
    const binding = ports.plans.getPlanBinding(planId);
    let thread = binding?.threadId
      ? ports.workspace.value.threads.find((candidate) => candidate.id === binding.threadId) ?? null : null;
    if (!thread) {
      thread = ports.projects.latestRepositoryThread(
        ports.workspace.value.threads, repository.id, ports.workspace.activeThreadIdRef.current,
      );
    }
    if (!thread) {
      thread = await ports.projects.runOperation(await ports.projects.startThreadWorktree(repository.id, ""));
      ports.workspace.setValue((current) => ({ ...current, threads: [thread!, ...current.threads] }));
    }
    if (
      !binding || binding.threadId !== thread.id || binding.worktreePath !== thread.worktreePath
      || binding.repositoryId !== repository.id
    ) {
      await ports.plans.bindPlanWorktree(planId, {
        planId, repositoryId: repository.id, worktreePath: thread.worktreePath,
        slug: plan.slug, threadId: thread.id,
      });
    }
    const base = thread.id === ports.workspace.activeThreadIdRef.current
      ? ports.tabs.current.current : ports.tabs.byThread.current[thread.id] ?? emptyWorkspaceTabs();
    const tabs = openPlanTab(base, { planId, title: plan.title });
    ports.tabs.byThread.current[thread.id] = tabs;
    if (thread.id === ports.workspace.activeThreadIdRef.current) {
      ports.tabs.setCurrent(tabs);
      ports.navigation.setRouteDirect("live");
    } else ports.navigation.openThreadWorkspace(thread.id);
    ports.navigation.setRailVisibility((current) => ({ ...current, filesPanelOpen: true }));
    return true;
  }, [ports]);
  return { openPlanInWorkspace };
}
