import type { PublicUser } from './event-contract.js';
import type { NativeSessionReceipt } from '../clerk/clerk-native-session.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';
import { authStorageRevision, captureAuthStorageFailure, clearAuthStorageFailure, recoverAuthStorageFailure } from '../clerk/clerk-storage-state.js';

export type ClerkFapiRequest = {
  method: string;
  url: string;
  publishableKey: string;
  authEpoch: number;
  logout: boolean;
  headers: [string, string][];
  body: string | null;
};

export type ClerkFapiResponse = {
  status: number;
  headers: [string, string][];
  body: string;
};

/** Pending logout requires cleanup, so token refresh must remain paused. */
export const isAuthLogoutPending = (reason: unknown): boolean =>
  typeof reason === 'object' && reason !== null && 'code' in reason && reason.code === 'auth_logout_pending';

/** Sends one FAPI request through the native, host-locked Clerk command. */
export const clerkFapiRequest = (request: ClerkFapiRequest): Promise<ClerkFapiResponse> =>
  authCall<ClerkFapiResponse>('clerk_fapi_request', { request });

/** Publishes the Clerk session whose signed token owns the native Workspace. */
export const syncClerkSession = ({ token, expiresAt, user, authEpoch }: {
  token: string;
  expiresAt: number;
  user: PublicUser;
  authEpoch: number;
}): Promise<void | NativeSessionReceipt> => isBrowserPreview
  ? Promise.resolve()
  : authCall<NativeSessionReceipt>('sync_clerk_session', {
    session: { token, expires_at: expiresAt, user, auth_epoch: authEpoch },
  });

export const clearClerkSession = async (
  expectedUserId: string | null = null,
  isCurrent: () => boolean = () => true,
): Promise<void> => {
  if (isBrowserPreview) return;
  const authEpoch = await getClerkAuthEpoch();
  if (!isCurrent()) return;
  await authCall('clear_clerk_session', { auth_epoch: authEpoch, expected_user_id: expectedUserId });
};

export const clerkOAuthCallbackUrl = (): Promise<string> => isBrowserPreview
  ? Promise.resolve('exec://auth/callback')
  : authCall('clerk_oauth_callback_url');

export const takeClerkOAuthCallback = (): Promise<string | null> => isBrowserPreview
  ? Promise.resolve(null)
  : authCall('take_clerk_oauth_callback');

let mockClerkClientToken: string | null = null;
let mockAuthEpoch = 0;

function authCall<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const revision = authStorageRevision();
  return invokeFinite<T>(command, args).then(
    (value) => {
      if (command === 'get_clerk_client_token') recoverAuthStorageFailure(revision, 'read', 'invalid');
      if (command === 'save_clerk_client_token' || command === 'sync_clerk_session') recoverAuthStorageFailure(revision, 'save');
      if (command === 'clear_clerk_client_token') recoverAuthStorageFailure(revision, 'delete');
      return value;
    },
    (reason: unknown) => { captureAuthStorageFailure(reason); throw reason; },
  );
}

export const getClerkAuthEpoch = (): Promise<number> => isBrowserPreview
  ? Promise.resolve(mockAuthEpoch)
  : authCall('get_clerk_auth_epoch');

export const getClerkClientToken = (key: string, publishableKey: string): Promise<string | null> => isBrowserPreview
  ? Promise.resolve(mockClerkClientToken)
  : authCall('get_clerk_client_token', { key, publishable_key: publishableKey });

export const saveClerkClientToken = (key: string, value: string, authEpoch: number, publishableKey: string): Promise<void> => {
  if (isBrowserPreview) {
    if (authEpoch !== mockAuthEpoch) return Promise.reject({ code: 'auth_stale' });
    mockClerkClientToken = value;
    return Promise.resolve();
  }
  return authCall('save_clerk_client_token', { key, value, auth_epoch: authEpoch, publishable_key: publishableKey });
};

export const clearClerkClientToken = (key: string, publishableKey: string): Promise<void> => {
  if (isBrowserPreview) {
    mockClerkClientToken = null;
    mockAuthEpoch += 1;
    return Promise.resolve();
  }
  return authCall('clear_clerk_client_token', { key, publishable_key: publishableKey });
};

/** Fence pending work and durably remove this device's login before remote logout. */
export const signOutClerk = async (publishableKey: string): Promise<number> => {
  const revision = authStorageRevision();
  let authEpoch: number;
  if (isBrowserPreview) {
    mockAuthEpoch += 1;
    mockClerkClientToken = null;
    authEpoch = mockAuthEpoch;
  } else {
    authEpoch = await authCall<number>('sign_out_clerk', { publishable_key: publishableKey });
  }
  clearAuthStorageFailure(revision);
  return authEpoch;
};

export const finishClerkSignOut = (authEpoch: number): Promise<void> => isBrowserPreview
  ? Promise.resolve()
  : authCall('finish_clerk_sign_out', { auth_epoch: authEpoch });
