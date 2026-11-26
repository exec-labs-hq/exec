import { finishClerkSignOut, getClerkClientToken, signOutClerk } from '../tauri/auth.js';
import { CLERK_CLIENT_TOKEN_KEY } from './clerk-desktop-bridge.js';
import { beginAuthSignOut } from './clerk-storage-state.js';
import { createLogger } from '../logging/index.js';

const log = createLogger('auth');

let logoutCredential: string | null = null;
let activeSignOut: Promise<void> | null = null;

/** The pinned Clerk SDK uses these routes to remove all or one session. */
export function isClerkLogoutRequest(method: string, url: URL): boolean {
  return (method === 'DELETE' && /^\/v1\/client(?:\/(?:[A-Za-z0-9_-]+\/)?sessions)?$/.test(url.pathname))
    || (method === 'POST' && /^\/v1\/client\/sessions\/[A-Za-z0-9_-]+\/remove$/.test(url.pathname));
}

export function clerkLogoutCredential(method: string, url: URL): string | null {
  return isClerkLogoutRequest(method, url) ? logoutCredential : null;
}

/** Local cleanup succeeds first. Remote failure cannot restore local login. */
export function signOutDesktopClerk(providerSignOut: () => Promise<void>): Promise<void> {
  // One renderer has one scoped revocation credential; overlapping callers share its owner.
  activeSignOut ??= signOutOnce(providerSignOut).finally(() => { activeSignOut = null; });
  return activeSignOut;
}

async function signOutOnce(providerSignOut: () => Promise<void>): Promise<void> {
  const finishTransition = beginAuthSignOut();
  try {
    const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ?? '';
    const token = await getClerkClientToken(CLERK_CLIENT_TOKEN_KEY, publishableKey).catch(() => null);
    const authEpoch = await signOutClerk(publishableKey);
    logoutCredential = token;
    try {
      await providerSignOut();
    } catch {
      // The device is already signed out. Revocation can fail while offline.
      log.error('Remote sign-out could not be completed');
    } finally {
      logoutCredential = null;
      await finishClerkSignOut(authEpoch);
    }
  } finally {
    finishTransition();
  }
}
