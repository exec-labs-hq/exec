export type AuthStorageFailure = 'read' | 'save' | 'delete' | 'invalid' | 'logout_pending';
let failure: AuthStorageFailure | null = null;
let logoutPending = false;
let signOutAttempts = 0;
let revision = 0;
const listeners = new Set<() => void>();

export const authStorageFailure = (): AuthStorageFailure | null => failure;
/** Failed saved-login removal also requires cleanup before account work resumes. */
export const authLogoutPending = (): boolean => logoutPending || signOutAttempts > 0 || failure === 'delete';
export const authStorageRevision = (): number => revision;
export const subscribeAuthStorageFailure = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const notify = (): void => { for (const listener of listeners) listener(); };

/** Local intent suspends account-owned work before the first native request. */
export function beginAuthSignOut(): () => void {
  signOutAttempts += 1;
  notify();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    signOutAttempts -= 1;
    notify();
  };
}

/** Only known native error codes reach copy. Diagnostics and tokens stay private. */
export function captureAuthStorageFailure(reason: unknown): void {
  if (!reason || typeof reason !== 'object' || !('code' in reason)) return;
  const code = String(reason.code);
  if (code === 'auth_logout_pending') {
    revision += 1;
    logoutPending = true;
    if (failure !== 'delete') failure = 'logout_pending';
    notify();
    return;
  }
  const kind = /^auth_storage_(read|save|delete|invalid)$/.exec(code)?.[1];
  if (!kind) return;
  revision += 1;
  // A delayed ordinary request cannot replace the required logout recovery.
  if (!logoutPending || kind === 'delete') failure = kind as AuthStorageFailure;
  notify();
}

export function clearAuthStorageFailure(expectedRevision?: number): void {
  if (expectedRevision !== undefined && expectedRevision !== revision) return;
  revision += 1;
  failure = null;
  logoutPending = false;
  notify();
}

/** Only the attempt that observed this warning can recover it; logout needs explicit cleanup. */
export function recoverAuthStorageFailure(expectedRevision: number, ...kinds: AuthStorageFailure[]): void {
  if (!logoutPending && failure && kinds.includes(failure)) clearAuthStorageFailure(expectedRevision);
}

export function authStorageFailureMessage(kind: AuthStorageFailure): string {
  switch (kind) {
    case 'read': return "Couldn't read your saved sign-in. Try again or reset your saved sign-in.";
    case 'save': return "Couldn't save your sign-in. Check that Exec can write its files, then try again.";
    case 'delete': return "Couldn't remove your saved sign-in. Try signing out again.";
    case 'invalid': return "Your saved sign-in couldn't be restored. Reset it to sign in again.";
    case 'logout_pending': return 'Finish signing out to continue.';
  }
}
