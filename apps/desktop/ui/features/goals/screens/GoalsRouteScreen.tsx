import type { ReactNode } from 'react';

export interface GoalsRouteScreenProps {
  active: boolean;
  renderGoals: () => ReactNode;
}

/** Keeps the generic Goal board mounted only for Goal destinations. */
export function GoalsRouteScreen({ active, renderGoals }: GoalsRouteScreenProps): React.JSX.Element {
  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!active}>
      {active ? renderGoals() : null}
    </section>
  );
}
