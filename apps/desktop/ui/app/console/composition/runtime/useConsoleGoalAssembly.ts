import { useOpenPlanInWorkspace } from '../../../../features/goals/public.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleGoalAssemblyInput {
  root: ReturnType<typeof useConsoleRootState>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Wires the Plan Board to ordinary repository workspace tabs. */
export function useConsoleGoalAssembly({ root, workspace }: ConsoleGoalAssemblyInput) {
  return useOpenPlanInWorkspace({
    activeThreadIdRef: workspace.activeThreadIdRef,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    openThreadWorkspace: workspace.openThreadWorkspace,
    setRouteDirect: root.setRouteDirect,
  });
}
