import type { AuthView } from '../events.js';

export const KEYCHAIN_RECOVERY_COPY = {
  title: "Exec can't access your secure session",
  description: 'Allow access to continue using Exec.',
  retry: 'Try again',
  quit: 'Quit Exec',
} as const;

/** The credential store is native-only. Its unavailable state must block the
 * generic web sign-in UI until the user explicitly retries or exits Exec. */
export const needsKeychainAccessRecovery = (view: AuthView): boolean =>
  view.phase === 'error' && view.reason === 'keychain_unavailable';

/** Native auth events are not replayed to late webviews. Keep reconciling the
 * authoritative snapshot during startup and while a user can retry keychain
 * access, then stop for every settled state. */
export const needsAuthReconciliation = (view: AuthView): boolean =>
  view.phase === 'loading' || needsKeychainAccessRecovery(view);
