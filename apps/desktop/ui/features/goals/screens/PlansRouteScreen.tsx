import type { ReactNode } from 'react';

export type PlansRoute =
  | { kind: 'plans'; view: 'list' | 'board' }
  | { kind: 'archived-plan'; planId: string }
  | null;

export interface PlansRouteScreenProps {
  route: PlansRoute;
  renderPlans: (view: 'list' | 'board') => ReactNode;
  renderArchivedPlan: (planId: string) => ReactNode;
}

/** Keeps the active Plan route mounted, including saved archived-plan views. */
export function PlansRouteScreen({
  route,
  renderPlans,
  renderArchivedPlan,
}: PlansRouteScreenProps): React.JSX.Element {
  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!route}>
      {route?.kind === 'plans'
        ? renderPlans(route.view)
        : route?.kind === 'archived-plan'
          ? renderArchivedPlan(route.planId)
          : null}
    </section>
  );
}
