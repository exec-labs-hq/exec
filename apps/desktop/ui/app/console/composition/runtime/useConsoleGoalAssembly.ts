import { useOpenGoalInWorkspace } from '../../../../features/goals/public.js';
import { latestRepositoryThread } from '../../../../entities/workspace/model/latest-repository-thread.js';
import { startCreateThreadWorktree } from '../../../../platform/tauri/projects/starts.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleGoalAssemblyInput {
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Wires the durable Goal board to ordinary repository workspace tabs. */
export function useConsoleGoalAssembly({ root, shell, workspace }: ConsoleGoalAssemblyInput) {
  return useOpenGoalInWorkspace({
    workspace: { value: root.workspace, setValue: root.setWorkspace, activeThreadIdRef: workspace.activeThreadIdRef },
    tabs: { current: workspace.workspaceTabsRef, byThread: workspace.workspaceTabsByThreadRef, setCurrent: workspace.setWorkspaceTabs },
    projects: { latestRepositoryThread, startThreadWorktree: startCreateThreadWorktree, runOperation: shell.runOperation },
    navigation: {
      confirmLeave: shell.confirmLeave,
      openThreadWorkspace: workspace.openThreadWorkspace,
      setRouteDirect: root.setRouteDirect,
      setRailVisibility: workspace.setWorkspaceRailVisibility,
    },
  });
}
