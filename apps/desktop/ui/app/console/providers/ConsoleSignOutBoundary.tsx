import { useSyncExternalStore, type ReactNode } from 'react';
import { authLogoutPending, subscribeAuthStorageFailure } from '../../../platform/clerk/clerk-storage-state.js';

/** Detach account-owned providers while logout settles; recovery stays outside. */
export function ConsoleSignOutBoundary({ children }: { children: ReactNode }): React.JSX.Element {
  const pending = useSyncExternalStore(subscribeAuthStorageFailure, authLogoutPending, authLogoutPending);
  return pending
    ? <main role="status" className="grid h-full place-items-center text-sm text-muted-foreground">Signing out...</main>
    : <>{children}</>;
}
