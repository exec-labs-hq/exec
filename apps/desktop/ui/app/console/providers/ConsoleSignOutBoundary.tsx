import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { authLogoutPending, subscribeAuthStorageFailure } from '../../../platform/clerk/clerk-storage-state.js';
import { companionSync } from '../../../platform/tauri/companion.js';

/** Detach account-owned providers while logout settles; recovery stays outside. */
export function ConsoleSignOutBoundary({ children }: { children: ReactNode }): React.JSX.Element {
  const pending = useSyncExternalStore(subscribeAuthStorageFailure, authLogoutPending, authLogoutPending);
  useEffect(() => {
    if (pending) void companionSync(null).catch(() => undefined);
  }, [pending]);
  return pending
    ? <main role="status" className="grid h-full place-items-center text-sm text-muted-foreground">Signing out...</main>
    : <>{children}</>;
}
