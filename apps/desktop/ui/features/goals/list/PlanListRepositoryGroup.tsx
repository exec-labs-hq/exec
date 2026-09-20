import type { RemotePlan } from '../model/contracts.js';
import type { PlanListHarnessIconRenderer } from './PlanListRow.js';
import { PlanListRow } from './PlanListRow.js';

export function PlanListRepositoryGroup({
  repository,
  plans,
  keys,
  unavailablePlanIds,
  defaultHarnessId,
  renderHarnessIcon,
  onOpenPlan,
}: {
  repository: string;
  plans: readonly RemotePlan[];
  keys: ReadonlyMap<string, string>;
  unavailablePlanIds: ReadonlySet<string>;
  defaultHarnessId: string;
  renderHarnessIcon: PlanListHarnessIconRenderer;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  return (
    <section className="pt-5">
      <h2 className="sticky top-0 z-10 border-b border-border bg-background/95 pb-2 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground backdrop-blur-xl">
        {repository}
      </h2>
      <div>
        {plans.map((plan) => (
          <PlanListRow
            key={plan.id}
            plan={plan}
            planKey={keys.get(plan.id) ?? ''}
            unavailable={unavailablePlanIds.has(plan.id)}
            defaultHarnessId={defaultHarnessId}
            renderHarnessIcon={renderHarnessIcon}
            onOpen={() => onOpenPlan(plan.id)}
          />
        ))}
      </div>
    </section>
  );
}
