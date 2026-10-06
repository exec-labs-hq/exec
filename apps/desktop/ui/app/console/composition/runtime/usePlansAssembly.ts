import { useOpenPlanInWorkspace } from '../../../../features/plans/public.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface PlansAssemblyInput {
  root: ReturnType<typeof useConsoleRootState>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Wires the Plan Board to ordinary repository workspace tabs. */
export function usePlansAssembly({ root, workspace }: PlansAssemblyInput) {
  return useOpenPlanInWorkspace({
    activeThreadIdRef: workspace.activeThreadIdRef,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    openThreadWorkspace: workspace.openThreadWorkspace,
    setRouteDirect: root.setRouteDirect,
  });
}
