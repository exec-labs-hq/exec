import type { ReactNode } from 'react';

export interface NotificationsRouteScreenProps {
  active: boolean;
  renderPage: () => ReactNode;
}

/** Keeps the inbox page unmounted until the Notifications destination is open. */
export function NotificationsRouteScreen({ active, renderPage }: NotificationsRouteScreenProps): React.JSX.Element {
  return (
    <section className="min-h-0 flex-1 overflow-hidden" hidden={!active}>
      {active ? renderPage() : null}
    </section>
  );
}
