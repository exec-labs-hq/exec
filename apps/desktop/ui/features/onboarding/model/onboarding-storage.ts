/**
 * Whether this Mac has finished onboarding for an account.
 *
 * Why local: onboarding teaches this Mac's keys and asks for this Mac's permissions, so a second
 * Mac should show it again. The flag is per account so a new person on a shared Mac still sees it.
 */

/** The slice of `Storage` this module needs, so tests can pass a plain object. */
export interface OnboardingStoragePort {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

const KEY_PREFIX = 'exec.onboarding.v1:';
const DONE = 'done';

const keyFor = (accountId: string): string => `${KEY_PREFIX}${accountId}`;

/** The window's storage, or null where it is missing or blocked. */
export function browserStorage(): OnboardingStoragePort | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * True when the account finished or skipped onboarding on this Mac.
 * Unreadable storage counts as done: showing onboarding on every launch is worse than never.
 */
export function hasFinishedOnboarding(storage: OnboardingStoragePort | null, accountId: string): boolean {
  if (storage === null) return true;
  try {
    return storage.getItem(keyFor(accountId)) === DONE;
  } catch {
    return true;
  }
}

/** Remember that the account is done. Returns false when the flag could not be saved. */
export function rememberOnboardingFinished(storage: OnboardingStoragePort | null, accountId: string): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(keyFor(accountId), DONE);
    return true;
  } catch {
    return false;
  }
}

/** Remove a stale local cache entry when the durable backend store reports onboarding unfinished. */
export function clearOnboardingFinished(storage: OnboardingStoragePort | null, accountId: string): void {
  if (storage === null || typeof storage.removeItem !== 'function') return;
  try {
    storage.removeItem(keyFor(accountId));
  } catch {
    // Best-effort cache cleanup; authoritative state lives in the native store.
  }
}

/**
 * The local development switch: `VITE_EXEC_FORCE_ONBOARDING=true` shows onboarding on every launch.
 * Release builds ignore it, so a stray value in a build machine's `.env` never reaches people.
 */
export function onboardingForced(env: { DEV?: boolean; VITE_EXEC_FORCE_ONBOARDING?: string }): boolean {
  if (env.DEV !== true) return false;
  const value = env.VITE_EXEC_FORCE_ONBOARDING?.trim().toLowerCase();
  return value === 'true' || value === '1';
}
