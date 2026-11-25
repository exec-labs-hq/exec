import { useSyncExternalStore } from 'react';
import { ErrorNotice } from '../../components/ErrorNotice.js';
import { resetClerkDesktopClient } from './clerk-desktop-bridge.js';
import { authStorageFailure, authStorageFailureMessage, subscribeAuthStorageFailure } from './clerk-storage-state.js';

/** Native storage failures remain visible even when Clerk wraps the error. */
export function ClerkStorageNotice(): React.JSX.Element | null {
  const failure = useSyncExternalStore(subscribeAuthStorageFailure, authStorageFailure, authStorageFailure);
  if (!failure) return null;
  const reset = async (): Promise<void> => {
    await resetClerkDesktopClient();
    window.location.reload();
  };
  const needsCleanup = failure === 'delete' || failure === 'logout_pending';
  return (
    <ErrorNotice
      persistent
      title={authStorageFailureMessage(failure)}
      action={{
        label: failure === 'logout_pending' ? 'Finish signing out' : 'Try again',
        onClick: () => (needsCleanup ? reset() : window.location.reload()),
        failureMessage: "Couldn't reset saved sign-in. Try again.",
      }}
      secondaryAction={
        failure === 'read' || failure === 'invalid'
          ? {
              label: 'Reset saved sign-in',
              onClick: reset,
              failureMessage: "Couldn't reset saved sign-in. Try again.",
            }
          : undefined
      }
    />
  );
}
