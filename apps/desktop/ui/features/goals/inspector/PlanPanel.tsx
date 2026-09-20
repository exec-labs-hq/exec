import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { HarnessIcon, useReadyHarnesses } from '../../agents/public.js';
import { execIngest } from '../api/projector.js';
import type { PlanWorkContext } from '../model/projector.js';
import { useCadence } from '../provider/CadenceContext.js';
import { PlanInspectorRail } from './PlanInspectorRail.js';

/** Workspace rail adapter. The inspector itself owns its Plan presentation state. */
export function PlanPanel({ repository, activePlan, work, onOpenPlan }: {
  repository: Repository | null;
  activePlan?: { planId: string; slug: string; worktreePath: string } | null;
  work?: PlanWorkContext | null;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { organizationId, plans, getPlanDetail } = useCadence();
  const { items } = useReadyHarnesses();
  return <PlanInspectorRail repository={repository} activePlan={activePlan} work={work} onOpenPlan={onOpenPlan}
    organizationId={organizationId} plans={plans} getPlanDetail={getPlanDetail} ingestPlanProgress={execIngest}
    defaultHarnessId={items[0]?.harnessId ?? 'codex'}
    renderHarnessIcon={({ harnessId, label, size }) => <HarnessIcon harnessId={harnessId} label={label} size={size} />}
  />;
}
