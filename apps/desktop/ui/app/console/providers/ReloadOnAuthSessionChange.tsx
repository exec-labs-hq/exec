import { useCoreEvent } from '../../../components/hooks/index.js';

/** Reload the Console so its Clerk instance re-reads the shared native client
 * whenever the native session signs in or out. The Console preloads signed-out
 * at startup and shares one Clerk client across windows, so a reload is the
 * reliable way to reflect a sign-in that completed in the auth window. */
export function ReloadOnAuthSessionChange(): null {
  useCoreEvent('auth:session-changed', () => window.location.reload());
  return null;
}
