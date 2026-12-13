import { useAppUser } from '../../../platform/auth/useAppUser.js';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';

import { bumpLazyRetryEpoch, lazyWithRetry } from '../../../components/LazySurface.js';
import { createLogger } from '../../../platform/logging/index.js';
import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import { onboardingStateGet } from '../../../platform/tauri/onboarding-state.js';
import type { OnboardingAccount } from '../model/account.js';
import {
  browserStorage,
  clearOnboardingFinished,
  hasFinishedOnboarding,
  onboardingForced,
  rememberOnboardingFinished,
} from '../model/onboarding-storage.js';
import { useVoiceUnlock } from '../runtime/useOnboardingHold.js';
import type { OnboardingScreenProps } from '../screens/OnboardingScreen.js';
import { OnboardingErrorBoundary } from './OnboardingErrorBoundary.js';

const log = createLogger('onboarding');

// The screen, its pictures, and its copy load only for someone who will see them.
const OnboardingScreen = lazyWithRetry<OnboardingScreenProps>(async () => ({
  default: (await import('../screens/OnboardingScreen.js')).OnboardingScreen,
}));

/**
 * Shows first-run onboarding over the Console for an account that has not finished it on this Mac,
 * and owns the single renderer voice-unlock lease across signed-out, onboarding, and account switches.
 */
export function OnboardingGate({ onBotCreated }: { onBotCreated: (identity: PersonalBotIdentity) => void }): React.JSX.Element | null {
  const { user } = useAppUser();
  const account = useMemo<OnboardingAccount | null>(() => {
    if (!user) return null;
    const email = user.primaryEmailAddress?.emailAddress ?? null;
    return {
      id: user.id,
      firstName: user.firstName,
      displayName: user.fullName ?? email ?? 'Your account',
      email,
      // Clerk always returns a URL, even for its generated placeholder; the shared avatar draws its own.
      imageUrl: user.hasImage ? user.imageUrl : null,
    };
  }, [user]);
  const accountId = account?.id ?? null;
  const forced = onboardingForced(import.meta.env);
  const [finishedAccountId, setFinishedAccountId] = useState<string | null>(null);
  const [dismissedAccountId, setDismissedAccountId] = useState<string | null>(null);
  const [backendStatus, setBackendStatus] = useState<{ accountId: string; completed: boolean } | null>(null);

  // Reconcile the WebKit localStorage fast cache with the authoritative Rust store in app_data_dir.
  useEffect(() => {
    if (accountId === null || forced) return undefined;
    let cancelled = false;
    void onboardingStateGet(accountId).then(
      (status) => {
        if (cancelled || status === null) return;
        const storage = browserStorage();
        if (status.completed) {
          rememberOnboardingFinished(storage, accountId);
        } else {
          clearOnboardingFinished(storage, accountId);
        }
        setBackendStatus({ accountId, completed: status.completed });
      },
      () => {
        if (!cancelled) {
          log.warn('onboarding state could not be read from native store');
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [accountId, forced]);

  const authoritativeCompleted = backendStatus?.accountId === accountId ? backendStatus.completed : null;
  const finished = account !== null && (
    finishedAccountId === account.id
    || (!forced && (
      authoritativeCompleted !== null
        ? authoritativeCompleted
        : hasFinishedOnboarding(browserStorage(), account.id)
    ))
  );
  const open = account !== null && !finished && dismissedAccountId !== account.id;

  useVoiceUnlock({
    accountId,
    unlocked: Boolean(user) && account !== null && !open,
    onboardingOpen: Boolean(user) && open,
  });

  useEffect(() => {
    if (!open || accountId === null) return undefined;
    const expectedKey = `exec.onboarding.v1:${accountId}`;
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && event.key !== undefined) {
        if (event.key !== expectedKey) return;
        if (event.newValue === 'done' || hasFinishedOnboarding(browserStorage(), accountId)) {
          setFinishedAccountId(accountId);
        }
        return;
      }
      if (!onboardingForced(import.meta.env) && hasFinishedOnboarding(browserStorage(), accountId)) {
        setFinishedAccountId(accountId);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [open, accountId]);

  const handleClose = useCallback(() => {
    if (accountId === null) return;
    setFinishedAccountId(accountId);
  }, [accountId]);

  const handleCrash = useCallback(() => {
    if (accountId === null) return;
    bumpLazyRetryEpoch();
    setDismissedAccountId(accountId);
  }, [accountId]);

  if (!account || !open) return null;
  return (
    <OnboardingErrorBoundary key={account.id} onError={handleCrash}>
      {/* While the chunk loads, cover the window so the Console does not flash before onboarding. */}
      <Suspense fallback={<div className="fixed inset-0 z-[100] bg-background" />}>
        <OnboardingScreen account={account} onClose={handleClose} onBotCreated={onBotCreated} />
      </Suspense>
    </OnboardingErrorBoundary>
  );
}
