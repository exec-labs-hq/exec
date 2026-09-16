import type { ReactNode } from 'react';

import { MemoryPage } from './MemoryPage.js';

export interface MemoryRouteScreenProps {
  visible: boolean;
  memoryActive: boolean;
  renderPlaceholder: () => ReactNode;
}

/** Preserves the shared placeholder region while Memory owns its active page. */
export function MemoryRouteScreen({
  visible,
  memoryActive,
  renderPlaceholder,
}: MemoryRouteScreenProps): React.JSX.Element {
  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!visible}>
      {memoryActive ? (
        <div className="h-full overflow-y-auto px-8 py-6"><MemoryPage /></div>
      ) : (
        <div className="h-full overflow-y-auto px-8 py-6">
          <div className="mx-auto w-full max-w-[720px]">{renderPlaceholder()}</div>
        </div>
      )}
    </section>
  );
}
