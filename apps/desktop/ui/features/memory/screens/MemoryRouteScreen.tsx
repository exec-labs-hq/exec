import type { ReactNode } from 'react';

export interface MemoryRouteScreenProps {
  active: boolean;
  renderMemory: () => ReactNode;
}

/** Keeps the Memory feature mounted only while a Memory destination is active. */
export function MemoryRouteScreen({
  active,
  renderMemory,
}: MemoryRouteScreenProps): React.JSX.Element {
  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!active}>
      {active ? renderMemory() : null}
    </section>
  );
}
