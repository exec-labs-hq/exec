import { useCallback, type Dispatch, type SetStateAction } from "react";
import { emptyWorkspaceTabs } from "../../../entities/workspace-tab/model/state.js";
import { openPlanTab } from "../../../entities/workspace-tab/model/plan-tabs.js";
import type { WorkspaceTabsState } from "../../../entities/workspace-tab/model/state.js";
import type { Repository, Thread, Workspace } from "../../../entities/workspace/model/workspace.js";
import { errorMessage, type OperationSnapshot } from "../../../platform/tauri/operations.js";
import { deriveTitle, normalizeRemote, slugify } from "../model/identity.js";
import type { CadenceContextValue, PlanWorktreeBinding } from "../model/runtime.js";

type Setter<Value> = Dispatch<SetStateAction<Value>>;
type Rails = { sidebarOpen: boolean; filesPanelOpen: boolean };

interface PlanWorkspaceRuntimePorts {
  plans: Pick<CadenceContextValue, "createPlan" | "bindPlanRepository" | "bindPlanWorktree">;
  workspace: {
    value: Workspace;
    setValue: Setter<Workspace>;
    activeThreadIdRef: { current: string | null };
  };
  tabs: {
    current: { current: WorkspaceTabsState };
    byThread: { current: Record<string, WorkspaceTabsState> };
    setCurrent: Setter<WorkspaceTabsState>;
  };
  projects: {
    startThreadWorktree: (repositoryId: string, title: string) => Promise<OperationSnapshot<Thread>>;
    runOperation: <Result>(accepted: OperationSnapshot<Result>) => Promise<Result>;
  };
  navigation: {
    openThreadWorkspace: (threadId: string) => void;
    setRouteDirect: Setter<string>;
    setRailVisibility: Setter<Rails>;
  };
  feedback: {
    setBusy: Setter<boolean>;
    setError: Setter<string | null>;
  };
}

/** Creates a planning worktree and its portable cloud plan without touching Run. */
export function usePlanWorkspaceRuntime(ports: PlanWorkspaceRuntimePorts) {
  const startPlanFlow = useCallback(async (
    repositoryId: string,
    prompt: string,
    targetThread?: Thread | null,
  ): Promise<void> => {
    const repository = ports.workspace.value.repositories.find((item) => item.id === repositoryId);
    if (!repository) return;
    ports.feedback.setBusy(true);
    ports.feedback.setError(null);
    try {
      const thread = targetThread ?? await ports.projects.runOperation(
        await ports.projects.startThreadWorktree(repositoryId, ""),
      );
      if (!targetThread) {
        ports.workspace.setValue((current) => ({ ...current, threads: [thread, ...current.threads] }));
      }
      const title = deriveTitle(prompt);
      const planId = `plan_${crypto.randomUUID().replace(/-/g, "")}`;
      const slug = `${slugify(title)}-${planId.slice(-6)}`;
      const { canonicalRemote, origin } = normalizeRemote(repository.remoteUrl);
      await ports.plans.createPlan({
        id: planId, title, slug, canonicalRemote, repositoryOrigin: origin,
        repositoryName: repository.name, branch: thread.branch, baseCommit: "",
      });
      if (thread.worktreePath) {
        try {
          await ports.plans.bindPlanWorktree(planId, binding(planId, repositoryId, thread, slug));
        } catch (error) {
          console.warn(`[plan] durable worktree binding failed for ${planId}; using in-memory binding: ${errorMessage(error)}`);
          ports.plans.bindPlanRepository(planId, {
            planId, repositoryId, worktreePath: thread.worktreePath, slug, threadId: null,
          });
        }
      } else {
        ports.plans.bindPlanRepository(planId, {
          planId, repositoryId, worktreePath: repository.path, slug, threadId: null,
        });
      }
      const currentThread = ports.workspace.value.threads.find(
        (item) => item.id === ports.workspace.activeThreadIdRef.current,
      );
      const carriedPlans = currentThread?.repositoryId === repositoryId
        ? ports.tabs.current.current.tabs.filter((tab) => tab.kind === "plan") : [];
      const base = targetThread
        ? (thread.id === ports.workspace.activeThreadIdRef.current
            ? ports.tabs.current.current : ports.tabs.byThread.current[thread.id] ?? emptyWorkspaceTabs())
        : { tabs: carriedPlans, activeId: carriedPlans.at(-1)?.id ?? "" };
      const tabs = openPlanTab(base, { planId, title });
      ports.tabs.byThread.current[thread.id] = tabs;
      if (thread.id === ports.workspace.activeThreadIdRef.current) {
        ports.tabs.setCurrent(tabs);
        ports.navigation.setRouteDirect("live");
      } else ports.navigation.openThreadWorkspace(thread.id);
      ports.navigation.setRailVisibility((current) => ({ ...current, filesPanelOpen: true }));
    } catch (error) {
      if (!(error instanceof Error && error.name === "cancelled")) ports.feedback.setError(errorMessage(error));
    } finally {
      ports.feedback.setBusy(false);
    }
  }, [ports]);
  return { startPlanFlow };
}

function binding(planId: string, repositoryId: string, thread: Thread, slug: string): PlanWorktreeBinding {
  return { planId, repositoryId, worktreePath: thread.worktreePath, slug, threadId: thread.id };
}
