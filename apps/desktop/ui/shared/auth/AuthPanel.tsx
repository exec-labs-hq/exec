import { useCallback, useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import type { AuthView } from '../events.js';
import { getAuthState, onAuthChanged, quitExec, retryKeychainAccess, startGoogleAuth } from '../ipc.js';
import {
  KEYCHAIN_RECOVERY_COPY,
  needsKeychainAccessRecovery,
} from './recovery.js';

const initial: AuthView = {
  phase: 'loading',
  reason: 'none',
  user: null,
  message: null,
};

function GoogleGlyph(): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-[24px] items-center justify-center rounded-full bg-background text-[14px] font-bold text-foreground"
    >
      G
    </span>
  );
}

export interface AuthController {
  view: AuthView;
  retryKeychainAccess: () => Promise<AuthView>;
}

export function useAuthController(): AuthController {
  const [view, setView] = useState(initial);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let reconcileTimer: number | undefined;

    const reconcile = async (): Promise<boolean> => {
      try {
        const current = await getAuthState();
        if (disposed) return true;
        setView(current);
        return current.phase !== 'loading';
      } catch {
        if (!disposed) {
          setView({
            phase: 'error',
            reason: 'native_unavailable',
            user: null,
            message: 'Sign-in is not available right now. Please try again.',
          });
        }
        return true;
      }
    };

    // Tauri does not replay events to webviews that mount after native startup.
    // Subscribe first, then reconcile from the authoritative native snapshot
    // until the one-time startup restore settles.
    void (async () => {
      try {
        const stop = await onAuthChanged((next) => {
          if (!disposed) setView(next);
          if (next.phase !== 'loading' && reconcileTimer !== undefined) {
            window.clearInterval(reconcileTimer);
            reconcileTimer = undefined;
          }
        });
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      } catch {
        // Snapshot reconciliation below remains the fallback.
      }

      if (await reconcile() || disposed) return;
      reconcileTimer = window.setInterval(() => {
        void reconcile().then((settled) => {
          if (settled && reconcileTimer !== undefined) {
            window.clearInterval(reconcileTimer);
            reconcileTimer = undefined;
          }
        });
      }, 250);
    })();

    return () => {
      disposed = true;
      if (reconcileTimer !== undefined) window.clearInterval(reconcileTimer);
      unlisten?.();
    };
  }, []);

  const retryKeychain = useCallback(async (): Promise<AuthView> => {
    const next = await retryKeychainAccess();
    setView(next);
    return next;
  }, []);

  return { view, retryKeychainAccess: retryKeychain };
}

export function useAuthView(): AuthView {
  return useAuthController().view;
}

interface AuthPanelContentProps {
  view: AuthView;
  context?: 'onboarding' | 'returning';
  onSignedIn?: (view: AuthView) => void;
  onRetryKeychain?: () => Promise<AuthView>;
}

function KeychainAccessRecovery({
  onRetryKeychain = retryKeychainAccess,
}: Pick<AuthPanelContentProps, 'onRetryKeychain'>): React.JSX.Element {
  const [retrying, setRetrying] = useState(false);

  const retry = async (): Promise<void> => {
    setRetrying(true);
    try {
      await onRetryKeychain();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <Card maxWidth={400} padding={5} aria-live="polite">
      <VStack gap={3} hAlign="center" vAlign="center">
        <Icon icon="error" color="error" size="md" />
        <VStack gap={1} hAlign="center">
          <Heading level={4}>{KEYCHAIN_RECOVERY_COPY.title}</Heading>
          <Text type="supporting" color="secondary">
            {KEYCHAIN_RECOVERY_COPY.description}
          </Text>
        </VStack>
        <HStack gap={2} hAlign="center">
          <Button
            label={KEYCHAIN_RECOVERY_COPY.retry}
            variant="primary"
            clickAction={retry}
            isDisabled={retrying}
            isLoading={retrying}
          />
          <Button label={KEYCHAIN_RECOVERY_COPY.quit} variant="secondary" clickAction={quitExec} />
        </HStack>
      </VStack>
    </Card>
  );
}

/** Presentational auth panel for roots that already own the auth subscription. */
export function AuthPanelContent({
  view,
  context = 'onboarding',
  onSignedIn,
  onRetryKeychain,
}: AuthPanelContentProps): React.JSX.Element {
  useEffect(() => {
    if (view.phase === 'signed_in') onSignedIn?.(view);
  }, [view, onSignedIn]);

  if (view.phase === 'loading') {
    // Normal credential restoration is intentionally silent. A terminal
    // keychain failure has its own explicit, non-dismissible recovery state.
    return <div className="min-h-[230px]" aria-live="polite" />;
  }

  if (view.phase === 'signed_in') {
    return (
      <div className="min-h-[230px] pt-2" aria-live="polite">
        <div className="grid size-[72px] place-items-center rounded-full bg-foreground text-[30px] text-background">✓</div>
        <p className="mt-5 text-[16px] font-semibold text-foreground">You&apos;re signed in</p>
        <p className="mt-1 text-[14px] text-muted-foreground">{view.user?.email}</p>
      </div>
    );
  }

  if (needsKeychainAccessRecovery(view)) {
    return <KeychainAccessRecovery onRetryKeychain={onRetryKeychain} />;
  }

  const signing = view.phase === 'signing_in';
  const expired = view.reason === 'session_absolute_expired';
  const body = expired
    ? 'Your secure session has expired. Sign in again to continue using Exec.'
    : context === 'returning'
      ? 'Use Google to securely restore your Exec session.'
      : 'Use your account to keep your Exec work tied to you.';

  return (
    <div className="min-h-[230px]" aria-live="polite">
      <h1 className="max-w-[520px] text-[52px] font-medium leading-[1.02] tracking-[-0.035em] text-foreground">
        {signing ? 'Continue in your browser' : 'Sign in to Exec'}
      </h1>
      <p className="mt-5 max-w-[460px] text-[16px] leading-[1.55] text-muted-foreground">
        {signing ? 'Finish signing in with Google. Exec will return here automatically.' : body}
      </p>
      <div className="mt-9 w-[300px]">
        <Button
          label={signing ? 'Waiting for Google…' : view.phase === 'error' ? 'Try Google again' : 'Continue with Google'}
          icon={<GoogleGlyph />}
          variant="primary"
          size="lg"
          isDisabled={signing}
          isLoading={signing}
          clickAction={startGoogleAuth}
          className="h-[50px] w-full justify-center rounded-[9px] bg-foreground text-[15px] font-semibold text-background shadow-lg"
        />
      </div>
      {view.phase === 'error' && (
        <p className="mt-4 max-w-[460px] text-[14px] font-semibold text-danger" role="status">
          {view.message ?? "Sign-in couldn't be completed. Please try again."}
        </p>
      )}
    </div>
  );
}

/** Connected panel used by screens that do not already subscribe to auth. */
export function AuthPanel({
  context = 'onboarding',
  onSignedIn,
}: Omit<AuthPanelContentProps, 'view'>): React.JSX.Element {
  const { view, retryKeychainAccess: retry } = useAuthController();
  return <AuthPanelContent view={view} context={context} onSignedIn={onSignedIn} onRetryKeychain={retry} />;
}
