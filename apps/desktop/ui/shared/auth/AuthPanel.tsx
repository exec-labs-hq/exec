import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import type { AuthView } from '../events.js';
import { getAuthState, onAuthChanged, startGoogleAuth } from '../ipc.js';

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

export function useAuthView(): AuthView {
  const [view, setView] = useState(initial);

  useEffect(() => {
    let disposed = false;
    let eventReceived = false;
    let unlisten: (() => void) | undefined;

    // Subscribe before pulling the snapshot. Starting both concurrently can
    // lose a fast signed_in event: a stale signing_in snapshot may resolve
    // after the event and overwrite it, leaving the UI on the login screen
    // even though native auth and the keychain committed successfully.
    void (async () => {
      try {
        const stop = await onAuthChanged((next) => {
          eventReceived = true;
          if (!disposed) setView(next);
        });
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      } catch {
        // The snapshot below can still recover when event registration fails.
      }

      try {
        const current = await getAuthState();
        if (!disposed && !eventReceived) setView(current);
      } catch {
        if (!disposed && !eventReceived) {
          setView({
            phase: 'error',
            reason: 'native_unavailable',
            user: null,
            message: 'Sign-in is not available right now. Please try again.',
          });
        }
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return view;
}

interface AuthPanelContentProps {
  view: AuthView;
  context?: 'onboarding' | 'returning';
  onSignedIn?: (view: AuthView) => void;
}

/** Presentational auth panel for roots that already own the auth subscription. */
export function AuthPanelContent({
  view,
  context = 'onboarding',
  onSignedIn,
}: AuthPanelContentProps): React.JSX.Element {
  useEffect(() => {
    if (view.phase === 'signed_in') onSignedIn?.(view);
  }, [view, onSignedIn]);

  if (view.phase === 'loading') {
    return (
      <div className="min-h-[230px]" aria-live="polite">
        <p className="text-[15px] font-medium text-muted-foreground">Checking your secure session…</p>
      </div>
    );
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

  const signing = view.phase === 'signing_in';
  const expired = view.reason === 'session_absolute_expired';
  const body = expired
    ? 'Your secure session has expired. Sign in again to continue using Vox.'
    : context === 'returning'
      ? 'Use Google to securely restore your Vox session.'
      : 'Use your account to keep your Vox work tied to you.';

  return (
    <div className="min-h-[230px]" aria-live="polite">
      <h1 className="max-w-[520px] text-[52px] font-medium leading-[1.02] tracking-[-0.035em] text-foreground">
        {signing ? 'Continue in your browser' : 'Sign in to Vox'}
      </h1>
      <p className="mt-5 max-w-[460px] text-[16px] leading-[1.55] text-muted-foreground">
        {signing ? 'Finish signing in with Google. Vox will return here automatically.' : body}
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
  const view = useAuthView();
  return <AuthPanelContent view={view} context={context} onSignedIn={onSignedIn} />;
}
