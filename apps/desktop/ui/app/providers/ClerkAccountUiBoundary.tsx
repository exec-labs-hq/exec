import { useClerk, useUser } from '@clerk/react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ErrorNotice } from '../../components/ErrorNotice.js';
import { ClerkAccountUiContext } from '../../platform/clerk/clerk-account-ui.js';
import { execClerkAppearance } from '../../platform/clerk/clerk-appearance.js';

export interface ClerkAccountUiBoundaryProps {
  preloadUserProfile: () => Promise<void>;
  children: ReactNode;
}

/** Preloads Clerk's account UI bundle on demand and surfaces bounded recovery on failure. */
export function ClerkAccountUiBoundary({ preloadUserProfile, children }: ClerkAccountUiBoundaryProps): React.JSX.Element {
  const clerk = useClerk();
  const { isSignedIn, user } = useUser();
  const userId = user?.id ?? null;
  const signedIn = Boolean(isSignedIn);
  const [opening, setOpening] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const mountedRef = useRef(true);
  const sessionGenRef = useRef(0);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const renderSessionRef = useRef({ signedIn, userId });
  const effectSessionRef = useRef({ signedIn, userId });
  const latestRef = useRef({ clerk, preloadUserProfile, signedIn, userId });
  latestRef.current = { clerk, preloadUserProfile, signedIn, userId };

  if (renderSessionRef.current.signedIn !== signedIn || renderSessionRef.current.userId !== userId) {
    renderSessionRef.current = { signedIn, userId };
    sessionGenRef.current += 1;
    inFlightRef.current = null;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionGenRef.current += 1;
      inFlightRef.current = null;
    };
  }, []);

  useEffect(() => {
    const prev = effectSessionRef.current;
    effectSessionRef.current = { signedIn, userId };
    if (!signedIn || prev.signedIn !== signedIn || prev.userId !== userId) {
      sessionGenRef.current += 1;
      inFlightRef.current = null;
      setOpening(false);
      setLoadFailed(false);
    }
  }, [signedIn, userId]);

  const attemptOpen = useCallback((): Promise<boolean> => {
    if (!latestRef.current.signedIn) return Promise.resolve(false);
    if (inFlightRef.current) return inFlightRef.current;

    const startGen = sessionGenRef.current;
    const startUserId = latestRef.current.userId;
    const isStale = (): boolean =>
      !mountedRef.current || sessionGenRef.current !== startGen || !latestRef.current.signedIn || latestRef.current.userId !== startUserId;

    setOpening(true);
    const flight = latestRef.current
      .preloadUserProfile()
      .then(() => {
        if (isStale()) return false;
        setLoadFailed(false);
        latestRef.current.clerk.openUserProfile(execClerkAppearance());
        return true;
      })
      .catch(() => {
        if (isStale()) return false;
        setLoadFailed(true);
        return false;
      })
      .finally(() => {
        if (inFlightRef.current === flight) inFlightRef.current = null;
        if (mountedRef.current && sessionGenRef.current === startGen) setOpening(false);
      });

    inFlightRef.current = flight;
    return flight;
  }, []);

  const openUserProfile = useCallback(async (): Promise<void> => { await attemptOpen(); }, [attemptOpen]);
  const retryOpenUserProfile = useCallback(async (): Promise<void> => {
    if (!(await attemptOpen())) throw new Error('Account settings unavailable');
  }, [attemptOpen]);
  const value = useMemo(() => ({ opening, openUserProfile }), [opening, openUserProfile]);

  return (
    <ClerkAccountUiContext.Provider value={value}>
      {children}
      {loadFailed && (
        <div className="fixed left-1/2 top-12 z-[90] flex w-full max-w-md -translate-x-1/2 flex-col px-4">
          <ErrorNotice
            className="shadow-floating"
            title="Couldn't open account settings"
            description="Check your connection and try again."
            action={{
              label: 'Try again',
              onClick: retryOpenUserProfile,
              failureMessage: "Account settings still couldn't be opened. Check your connection and try again.",
            }}
            onDismiss={() => setLoadFailed(false)}
          />
        </div>
      )}
    </ClerkAccountUiContext.Provider>
  );
}
