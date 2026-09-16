import {
  useOpenPlanInWorkspace,
  usePlanImplementation,
  usePlanWorkspaceRuntime,
} from '../../../../features/plans/public.js';

interface ConsolePlanFlowsInput {
  implementation: Parameters<typeof usePlanImplementation>[0];
  openPlan: Parameters<typeof useOpenPlanInWorkspace>[0];
  workspacePlan: Parameters<typeof usePlanWorkspaceRuntime>[0];
}

/** Wires existing Plan feature runtimes to the root's explicit workspace ports. */
export function useConsolePlanFlows({ implementation, openPlan, workspacePlan }: ConsolePlanFlowsInput) {
  const { startPlanFlow } = usePlanWorkspaceRuntime(workspacePlan);
  const { openPlanInWorkspace } = useOpenPlanInWorkspace(openPlan);
  const { startPlanImplementation } = usePlanImplementation(implementation);
  return { openPlanInWorkspace, startPlanFlow, startPlanImplementation };
}
