import type { ReactNode } from 'react';

export interface PlansRouteScreenProps {
  active: boolean;
  renderPlans: () => ReactNode;
}

/** Keeps the Plans board mounted only while its route is active. */
export function PlansRouteScreen({ active, renderPlans }: PlansRouteScreenProps): React.JSX.Element {
  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!active}>
      {active ? renderPlans() : null}
    </section>
  );
}
