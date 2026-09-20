import type { ReactNode } from 'react';

/** Keeps the legacy Plan editor untouched while the Goal tab owns its placement. */
export function GoalTabPlan({
  planId,
  renderPlan,
}: {
  planId: string | null;
  renderPlan?: (planId: string) => ReactNode;
}): React.JSX.Element {
  if (!planId) {
    return <p className="px-3 py-5 text-[12.5px] text-muted-foreground">This Goal has no Plan.</p>;
  }
  if (!renderPlan) {
    return <p className="px-3 py-5 text-[12.5px] text-muted-foreground">The Plan is unavailable in this workspace.</p>;
  }
  return <div className="min-h-0 flex-1">{renderPlan(planId)}</div>;
}
