import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useMemo } from 'react';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { PlanListSkeleton } from '../../../components/skeletons/index.js';
import { useCadence } from '../provider/CadenceContext.js';
import { planKeys } from '../board/model/plan-keys.js';
import { PlanListRepositoryGroup } from './PlanListRepositoryGroup.js';
import type { PlanListHarnessIconRenderer } from './PlanListRow.js';
import { groupPlansForList } from './model/groups.js';

export function PlanList({
  query,
  unavailablePlanIds,
  defaultHarnessId,
  renderHarnessIcon,
  onOpenPlan,
}: {
  query: string;
  unavailablePlanIds: ReadonlySet<string>;
  defaultHarnessId: string;
  renderHarnessIcon: PlanListHarnessIconRenderer;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { plans, plansStatus, plansError, refreshPlans } = useCadence();
  const keys = useMemo(() => planKeys(plans.map((plan) => plan.id)), [plans]);
  const groups = useMemo(() => groupPlansForList(plans, query), [plans, query]);

  if (plansStatus === 'loading' && plans.length === 0) return <PlanListSkeleton />;

  if (plansStatus === 'error' && plans.length === 0) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center px-6">
        <Banner
          status="error"
          title={errorMessage(plansError, "Couldn't load plans.")}
          container="card"
          className="w-full max-w-[320px]"
          endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />}
        />
      </div>
    );
  }

  if (plans.length === 0) {
    return (
      <div className="grid h-full place-items-center px-6">
        <EmptyState title="No plans yet" description="Your plans will appear here." />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {plansStatus === 'error' && (
        <Banner
          status="error"
          title="Couldn't refresh plans."
          description="Showing the last known plans."
          container="section"
          endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-10">
        {groups.map((group) => (
          <PlanListRepositoryGroup
            key={group.repository}
            repository={group.repository}
            plans={group.plans}
            keys={keys}
            unavailablePlanIds={unavailablePlanIds}
            defaultHarnessId={defaultHarnessId}
            renderHarnessIcon={renderHarnessIcon}
            onOpenPlan={onOpenPlan}
          />
        ))}
        {groups.length === 0 && (
          <div className="py-20 text-center text-[12.5px] text-muted-foreground">
            No plans match your search.
          </div>
        )}
      </div>
    </div>
  );
}
