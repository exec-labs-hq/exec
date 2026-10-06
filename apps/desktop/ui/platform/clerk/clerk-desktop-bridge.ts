import {
  clearClerkClientToken,
  finishClerkSignOut,
  getClerkClientToken,
  saveClerkClientToken,
  signOutClerk,
} from '../tauri/auth.js';

export const CLERK_CLIENT_TOKEN_KEY = "__clerk_client_jwt";

type OAuthTransport = {
  getRedirectUrl: () => Promise<string>;
  open: (url: URL) => Promise<{ callbackUrl: string }>;
};

type ClerkDesktopBridge = {
  tokenCache: {
    getToken: (key: string) => Promise<string | null>;
    saveToken: (key: string, value: string, authEpoch: number) => Promise<void>;
    clearToken: (key: string) => Promise<void>;
  };
  oauthTransport?: {
    getRedirectUrl: () => Promise<string>;
    open: (url: string) => Promise<{ callbackUrl: string }>;
  };
};

declare global {
  interface Window {
    __exec_clerk_desktop?: ClerkDesktopBridge;
  }
}

/**
 * Supplies Clerk's official desktop renderer provider with Tauri-owned IPC.
 * The bridge is deliberately narrow: one fixed Clerk token-cache key is
 * enforced by Rust, and OAuth accepts only URLs validated by the native flow.
 */
export function installClerkDesktopBridge(
  oauthTransport?: OAuthTransport,
): void {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ?? '';
  window.__exec_clerk_desktop = {
    tokenCache: {
      getToken: (key) => getClerkClientToken(key, publishableKey),
      saveToken: (key, value, authEpoch) => saveClerkClientToken(key, value, authEpoch, publishableKey),
      clearToken: (key) => clearClerkClientToken(key, publishableKey),
    },
    ...(oauthTransport
      ? {
          oauthTransport: {
            getRedirectUrl: oauthTransport.getRedirectUrl,
            open: (url: string) => oauthTransport.open(new URL(url)),
          },
        }
      : {}),
  };
}

export async function resetClerkDesktopClient(): Promise<void> {
  const authEpoch = await signOutClerk(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ?? '');
  await finishClerkSignOut(authEpoch);
}
