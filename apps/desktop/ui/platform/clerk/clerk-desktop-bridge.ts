import {
  clearClerkClientToken,
  getClerkClientToken,
  saveClerkClientToken,
} from '../tauri/auth.js';

export const CLERK_CLIENT_TOKEN_KEY = "__clerk_client_jwt";

type OAuthTransport = {
  getRedirectUrl: () => Promise<string>;
  open: (url: URL) => Promise<{ callbackUrl: string }>;
};

type ClerkDesktopBridge = {
  tokenCache: {
    getToken: (key: string) => Promise<string | null>;
    saveToken: (key: string, value: string) => Promise<void>;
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
  window.__exec_clerk_desktop = {
    tokenCache: {
      getToken: getClerkClientToken,
      saveToken: saveClerkClientToken,
      clearToken: clearClerkClientToken,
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
  await clearClerkClientToken(CLERK_CLIENT_TOKEN_KEY);
}
