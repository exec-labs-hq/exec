import { PlanPanel, useCadence } from '../../plans/public.js';
import { WorkspaceRailPlanBranch } from '../rail/WorkspaceRailPlanBranch.js';
import type { RightPanelProps } from './model.js';

type WorkspaceRightPanelPlansProps = Pick<RightPanelProps,
  'activePlanId' | 'onOpenPlan' | 'onPlanInspectorHostChange' | 'planWork' | 'repository' | 'thread'
> & {
  planView: 'inspector' | 'list';
  setPlanView: (view: 'inspector' | 'list') => void;
};

/** Plan destination composition. Cadence keeps its existing provider and view until its own migration slice. */
export function WorkspaceRightPanelPlans({
  activePlanId = null, onOpenPlan, onPlanInspectorHostChange, planView, planWork = null, repository, setPlanView, thread,
}: WorkspaceRightPanelPlansProps): React.JSX.Element {
  const { getPlanBinding, getPlanByThread, plans } = useCadence();
  const planForThread = thread ? getPlanByThread(thread.id) : null;
  const selectedPlan = activePlanId ? plans.find((candidate) => candidate.id === activePlanId) ?? null : null;
  const selectedPlanBinding = activePlanId ? getPlanBinding(activePlanId) : null;
  const activePlan = selectedPlan && selectedPlanBinding
    ? { planId: selectedPlan.id, slug: selectedPlanBinding.slug, worktreePath: selectedPlanBinding.worktreePath }
    : planForThread
      ? { planId: planForThread.planId, slug: planForThread.binding.slug, worktreePath: planForThread.binding.worktreePath }
      : null;
  return <WorkspaceRailPlanBranch inspecting={activePlanId !== null && planView === 'inspector'}
    onShowList={() => setPlanView('list')} onInspectorHostChange={onPlanInspectorHostChange}>
    <PlanPanel repository={repository} activePlan={activePlan}
      work={planWork?.planId === activePlan?.planId ? planWork : null}
      onOpenPlan={(planId) => { if (planId === activePlanId) setPlanView('inspector'); onOpenPlan?.(planId); }} />
  </WorkspaceRailPlanBranch>;
}
