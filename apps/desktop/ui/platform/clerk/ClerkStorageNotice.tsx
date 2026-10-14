import { useState, useSyncExternalStore } from 'react';
import { resetClerkDesktopClient } from './clerk-desktop-bridge.js';
import { authStorageFailure, authStorageFailureMessage, subscribeAuthStorageFailure } from './clerk-storage-state.js';

/** Native storage failures remain visible even when Clerk wraps the error. */
export function ClerkStorageNotice(): React.JSX.Element | null {
  const failure = useSyncExternalStore(subscribeAuthStorageFailure, authStorageFailure, authStorageFailure);
  const [resetting, setResetting] = useState(false);
  if (!failure) return null;
  const reset = async (): Promise<void> => {
    if (resetting) return;
    setResetting(true);
    try {
      await resetClerkDesktopClient();
      window.location.reload();
    } catch {
      setResetting(false);
    }
  };
  return (
    <aside className="fixed inset-x-4 top-4 z-50 mx-auto flex max-w-lg flex-col gap-2 rounded-card border border-border bg-card p-4 shadow-floating" role="alert">
      <p className="type-caption text-destructive">{authStorageFailureMessage(failure)}</p>
      <div className="flex gap-2">
        <button type="button" disabled={resetting} onClick={() => failure === 'delete' || failure === 'logout_pending' ? void reset() : window.location.reload()} className="interactive-surface type-button rounded-sm border border-border px-3 py-1.5 text-foreground disabled:opacity-60">{failure === 'logout_pending' ? 'Finish signing out' : 'Try again'}</button>
        {(failure === 'read' || failure === 'invalid') && (
          <button type="button" disabled={resetting} onClick={() => void reset()} className="interactive-surface type-button rounded-sm border border-border px-3 py-1.5 text-destructive disabled:opacity-60">
            {resetting ? 'Resetting...' : 'Reset saved sign-in'}
          </button>
        )}
      </div>
    </aside>
  );
}
