import { useAuth, useSession, useUser } from '@clerk/react';
import { useEffect, useRef } from 'react';

import { clearClerkSession, syncClerkSession } from '../../platform/tauri/auth.js';
import { createSingleFlightRefresh, clerkTokenRefreshDelay } from '../../platform/clerk/clerk-session.js';
import { publishNativeSession } from '../../platform/clerk/clerk-native-session.js';
import { useCoreEvent } from '../../components/hooks/index.js';

/** Keeps native services on the same short-lived Clerk session as the webview. */
export function ClerkSessionBridge({ continuous = false }: { continuous?: boolean }): null {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { session } = useSession();
  const { user } = useUser();
  const synchronizeRef = useRef<() => void>(() => undefined);

  useCoreEvent('auth:refresh-required', () => {
    if (continuous) synchronizeRef.current();
  });

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn || !session || !user) {
      void clearClerkSession().catch(() => undefined);
      return;
    }

    let active = true;
    let timer: number | undefined;
    let retryDelayMs = 1_000;
    const schedule = (delayMs: number): void => {
      if (!continuous || !active) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => safelySynchronize(true), delayMs);
    };
    const publish = createSingleFlightRefresh((forceRefresh) => publishNativeSession(
      { getToken, user, publish: syncClerkSession },
      { skipCache: forceRefresh },
    ));
    const synchronize = async (forceRefresh: boolean): Promise<void> => {
      // The payload mapping is shared with Workspace activation so a token and
      // the organization it was minted for can never drift apart.
      const published = await publish(forceRefresh);
      if (!active || !published) return;
      retryDelayMs = 1_000;
      schedule(clerkTokenRefreshDelay(published.expiresAt));
    };

    const safelySynchronize = (forceRefresh: boolean): void => {
      void synchronize(forceRefresh).catch((error: unknown) => {
        console.error('[auth] Clerk session synchronization failed', error);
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
  }, [continuous, getToken, isLoaded, isSignedIn, session, user]);

  return null;
}
