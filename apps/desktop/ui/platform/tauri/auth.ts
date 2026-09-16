import { invoke } from '@tauri-apps/api/core';
import type { PublicUser } from './event-contract.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

export type ClerkFapiRequest = {
  method: string;
  url: string;
  publishableKey: string;
  headers: [string, string][];
  body: string | null;
};

export type ClerkFapiResponse = {
  status: number;
  headers: [string, string][];
  body: string;
};

/** Sends one FAPI request through the native, host-locked Clerk command. */
export const clerkFapiRequest = (request: ClerkFapiRequest): Promise<ClerkFapiResponse> =>
  invoke<ClerkFapiResponse>('clerk_fapi_request', { request });

/** Publishes the Clerk session whose signed token owns the native Workspace. */
export const syncClerkSession = ({ token, expiresAt, user }: {
  token: string;
  expiresAt: number;
  user: PublicUser;
}): Promise<void> => isBrowserPreview
  ? Promise.resolve()
  : invokeFinite('sync_clerk_session', {
    session: { token, expires_at: expiresAt, user },
  });

export const clearClerkSession = (): Promise<void> => isBrowserPreview
  ? Promise.resolve()
  : invokeFinite('clear_clerk_session');

export const clerkOAuthCallbackUrl = (): Promise<string> => isBrowserPreview
  ? Promise.resolve('exec://auth/callback')
  : invokeFinite('clerk_oauth_callback_url');

export const takeClerkOAuthCallback = (): Promise<string | null> => isBrowserPreview
  ? Promise.resolve(null)
  : invokeFinite('take_clerk_oauth_callback');

let mockClerkClientToken: string | null = null;

export const getClerkClientToken = (key: string): Promise<string | null> => isBrowserPreview
  ? Promise.resolve(mockClerkClientToken)
  : invokeFinite('get_clerk_client_token', { key });

export const saveClerkClientToken = (key: string, value: string): Promise<void> => {
  if (isBrowserPreview) {
    mockClerkClientToken = value;
    return Promise.resolve();
  }
  return invokeFinite('save_clerk_client_token', { key, value });
};

export const clearClerkClientToken = (key: string): Promise<void> => {
  if (isBrowserPreview) {
    mockClerkClientToken = null;
    return Promise.resolve();
  }
  return invokeFinite('clear_clerk_client_token', { key });
};
