import { useAuth, useSession, useUser } from '@clerk/react';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { clearClerkSession, getClerkAuthEpoch, isAuthLogoutPending, syncClerkSession } from '../../platform/tauri/auth.js';
import { createSingleFlightRefresh, clerkTokenRefreshDelay } from '../../platform/clerk/clerk-session.js';
import { publishNativeSession } from '../../platform/clerk/clerk-native-session.js';
import { authLogoutPending, subscribeAuthStorageFailure } from '../../platform/clerk/clerk-storage-state.js';
import { useCoreEvent } from '../../components/hooks/index.js';
import { createLogger } from '../../platform/logging/index.js';

const log = createLogger('auth');

/** Keeps native services on the same short-lived Clerk session as the webview. */
export function ClerkSessionBridge({ continuous = false, onPublished }: {
  continuous?: boolean;
  /** The person the native services now hold, or null once they hold nobody. */
  onPublished?: (userId: string | null) => void;
}): null {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { session } = useSession();
  const { user } = useUser();
  const synchronizeRef = useRef<() => void>(() => undefined);
  const observedUser = useRef<string | null>(null);
  const logoutPending = useSyncExternalStore(subscribeAuthStorageFailure, authLogoutPending, authLogoutPending);

  useCoreEvent('auth:refresh-required', () => {
    if (continuous) synchronizeRef.current();
  });

  useEffect(() => {
    if (!isLoaded || logoutPending) return;
    if (!isSignedIn || !session || !user) {
      let current = true;
      onPublished?.(null);
      void clearClerkSession(observedUser.current, () => current).catch(() => undefined);
      return () => { current = false; };
    }
    observedUser.current = user.id;

    let active = true;
    let timer: number | undefined;
    let retryDelayMs = 1_000;
    let awaitingLogout = false;
    const schedule = (delayMs: number): void => {
      if (!continuous || !active) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => safelySynchronize(true), delayMs);
    };
    const publish = createSingleFlightRefresh((forceRefresh) => publishNativeSession(
      { getToken, getAuthEpoch: getClerkAuthEpoch, user, publish: syncClerkSession },
      { skipCache: forceRefresh },
    ));
    const synchronize = async (forceRefresh: boolean): Promise<void> => {
      const published = await publish(forceRefresh);
      if (!active || !published) return;
      onPublished?.(user.id);
      retryDelayMs = 1_000;
      schedule(clerkTokenRefreshDelay(published.expiresAt));
    };

    const safelySynchronize = (forceRefresh: boolean): void => {
      if (!active || awaitingLogout || authLogoutPending()) return;
      void synchronize(forceRefresh).catch((reason: unknown) => {
        if (isAuthLogoutPending(reason) || authLogoutPending()) {
          awaitingLogout = true;
          window.clearTimeout(timer);
          return;
        }
        log.error('Clerk session synchronization failed');
        schedule(retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
      });
    };
    synchronizeRef.current = () => safelySynchronize(true);
    safelySynchronize(false);
    return () => {
      active = false;
      window.clearTimeout(timer);
      synchronizeRef.current = () => undefined;
    };
  }, [continuous, getToken, isLoaded, isSignedIn, logoutPending, onPublished, session, user]);

  return null;
}
