import { useAuth, useSession, useUser } from '@clerk/react';
import { useEffect, useRef } from 'react';

import { clearClerkSession, syncClerkSession } from './ipc.js';
import { clerkTokenExpiresAt, clerkTokenRefreshDelay } from './clerk-session.js';
import { useCoreEvent } from './react/index.js';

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
      timer = window.setTimeout(safelySynchronize, delayMs);
    };
    const synchronize = async (): Promise<void> => {
      const token = await getToken();
      if (!active || !token) return;
      const expiresAt = clerkTokenExpiresAt(token);
      const primaryEmail = user.primaryEmailAddress;
      await syncClerkSession({
        token,
        expiresAt,
        user: {
          id: user.id,
          email: primaryEmail?.emailAddress ?? '',
          email_verified: primaryEmail?.verification?.status === 'verified',
          display_name: user.fullName ?? user.username ?? primaryEmail?.emailAddress ?? '',
          given_name: user.firstName ?? '',
          family_name: user.lastName ?? '',
          avatar_url: user.imageUrl,
        },
      });
      retryDelayMs = 1_000;
      schedule(clerkTokenRefreshDelay(expiresAt));
    };

    const safelySynchronize = (): void => {
      void synchronize().catch((error: unknown) => {
        console.error('[auth] Clerk session synchronization failed', error);
        schedule(retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
      });
    };
    synchronizeRef.current = safelySynchronize;
    safelySynchronize();
    return () => {
      active = false;
      window.clearTimeout(timer);
      synchronizeRef.current = () => undefined;
    };
  }, [continuous, getToken, isLoaded, isSignedIn, session, user]);

  return null;
}
