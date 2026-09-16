import { useCallback } from 'react';

import { createHarnessSession, closeHarnessSession, sendHarnessText } from '../../../../platform/tauri/harness/sessions.js';
import { listCurrentHarnessConversations } from '../../../../platform/tauri/harness/conversations.js';
import { startCreateThreadWorktree } from '../../../../platform/tauri/projects/starts.js';
import { loadWorkspace } from '../../../../platform/tauri/projects/workspace.js';
import {
  execClaimPlanImplementationWorktree,
  execGetPlanImplementationWorktree,
  execMaterializePlanImplementationSnapshot,
  execPlanBaseDrift,
  execPrepareCurrentTask,
  execReleaseUnusablePlanImplementationWorktree,
  planMatchesRepository,
  type RemotePlan,
} from '../../../../features/plans/public.js';
import { latestRepositoryThread } from '../../../../entities/workspace/model/latest-repository-thread.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import { useConsolePlanFlows } from './useConsolePlanFlows.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsolePlanAssemblyInput {
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Wires Plan feature ports to the Console shell without retaining Plan state. */
export function useConsolePlanAssembly({ root, shell, workspace }: ConsolePlanAssemblyInput) {
  const bindPlanRepositoryForPlan = useCallback(async (plan: RemotePlan): Promise<void> => {
    if (root.cadence.getPlanBinding(plan.id)) return;
    const matches = root.workspace.repositories.filter((repository) => planMatchesRepository(plan, repository));
    if (matches.length !== 1) {
      throw new Error("Open this plan's repository in Exec, then try again.");
    }
    const repository = matches[0]!;
    root.cadence.bindPlanRepository(plan.id, {
      planId: plan.id,
      repositoryId: repository.id,
      worktreePath: repository.path,
      slug: plan.slug,
      threadId: null,
    });
  }, [root.cadence, root.workspace.repositories]);

  const plans = useConsolePlanFlows({
    workspacePlan: {
      plans: root.cadence,
      workspace: { value: root.workspace, setValue: root.setWorkspace, activeThreadIdRef: workspace.activeThreadIdRef },
      tabs: { current: workspace.workspaceTabsRef, byThread: workspace.workspaceTabsByThreadRef, setCurrent: workspace.setWorkspaceTabs },
      projects: { startThreadWorktree: startCreateThreadWorktree, runOperation: shell.runOperation },
      navigation: { openThreadWorkspace: workspace.openThreadWorkspace, setRouteDirect: root.setRouteDirect, setRailVisibility: workspace.setWorkspaceRailVisibility },
      feedback: { setBusy: shell.setRepositoryFlowBusy, setError: shell.setRepositoryFlowError },
    },
    openPlan: {
      plans: root.cadence,
      workspace: { value: root.workspace, setValue: root.setWorkspace, activeThreadIdRef: workspace.activeThreadIdRef },
      tabs: { current: workspace.workspaceTabsRef, byThread: workspace.workspaceTabsByThreadRef, setCurrent: workspace.setWorkspaceTabs },
      projects: { latestRepositoryThread, startThreadWorktree: startCreateThreadWorktree, runOperation: shell.runOperation },
      navigation: {
        confirmLeave: shell.confirmLeave,
        navigateAfterLeaveConfirmed: shell.navigateAfterLeaveConfirmed,
        openThreadWorkspace: workspace.openThreadWorkspace,
        setRouteDirect: root.setRouteDirect,
        setRailVisibility: workspace.setWorkspaceRailVisibility,
      },
    },
    implementation: {
      workspace: { value: root.workspace, setValue: root.setWorkspace },
      tabs: { current: workspace.workspaceTabsRef, byThread: workspace.workspaceTabsByThreadRef, setCurrent: workspace.setWorkspaceTabs },
      projects: {
        releaseUnusableWorktree: execReleaseUnusablePlanImplementationWorktree,
        getImplementationWorktree: execGetPlanImplementationWorktree,
        loadWorkspace,
        startThreadWorktree: startCreateThreadWorktree,
        runOperation: shell.runOperation,
      },
      conversations: {
        listCurrent: listCurrentHarnessConversations,
        createSession: createHarnessSession,
        sendFirstRequest: sendHarnessText,
        closeSession: closeHarnessSession,
        readyBySession: root.harnessReadyByConversation,
      },
      platform: {
        claimWorktree: execClaimPlanImplementationWorktree,
        materializeSnapshot: execMaterializePlanImplementationSnapshot,
        prepareTaskDeclaration: execPrepareCurrentTask,
        planBaseDrift: execPlanBaseDrift,
      },
      navigation: {
        openThreadWorkspace: workspace.openThreadWorkspace,
        setPlanBaseDrift: root.setPlanBaseDrift,
        setPlanWorkWake: root.setPlanWorkWake,
      },
      feedback: { repositoryFlowBusy: shell.repositoryFlowBusy, setBusy: shell.setRepositoryFlowBusy },
    },
  });
  const startRepositoryWork = useCallback((repositoryId: string): void => {
    root.homeDraft.prepareRepositoryWork(repositoryId);
    shell.navigate('home');
  }, [root.homeDraft, shell.navigate]);

  return { bindPlanRepositoryForPlan, plans, startRepositoryWork };
}
