import {
  useOpenGoalInWorkspace,
  useOpenPlanInWorkspace,
  usePlanImplementation,
  usePlanWorkspaceRuntime,
} from '../../../../features/goals/public.js';

interface ConsolePlanFlowsInput {
  implementation: Parameters<typeof usePlanImplementation>[0];
  openGoal: Parameters<typeof useOpenGoalInWorkspace>[0];
  openPlan: Parameters<typeof useOpenPlanInWorkspace>[0];
  workspacePlan: Parameters<typeof usePlanWorkspaceRuntime>[0];
}

/** Wires existing Plan feature runtimes to the root's explicit workspace ports. */
export function useConsolePlanFlows({ implementation, openGoal, openPlan, workspacePlan }: ConsolePlanFlowsInput) {
  const { startPlanFlow } = usePlanWorkspaceRuntime(workspacePlan);
  const { openGoalInWorkspace } = useOpenGoalInWorkspace(openGoal);
  const { openPlanInWorkspace } = useOpenPlanInWorkspace(openPlan);
  const { startPlanImplementation } = usePlanImplementation(implementation);
  return { openGoalInWorkspace, openPlanInWorkspace, startPlanFlow, startPlanImplementation };
}
