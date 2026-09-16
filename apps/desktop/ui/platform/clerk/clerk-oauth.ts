const DEVELOPMENT_CALLBACK_ORIGIN = "http://127.0.0.1:47821";

export type ClerkOAuthProvider = "github" | "google";

type OAuthTransportResult = { callbackUrl: string };

type OAuthTransport = {
  getRedirectUrl: () => Promise<string>;
  open: (url: URL) => Promise<OAuthTransportResult>;
};

type PendingCallback = {
  resolve: (result: OAuthTransportResult) => void;
  reject: (error: Error) => void;
};

type OAuthTransportDependencies = {
  getRedirectUrl: () => Promise<string>;
  openExternalUrl: (url: string) => Promise<unknown>;
};

export type ClerkDesktopOAuth = {
  transport: OAuthTransport;
  acceptCallback: (callbackUrl: string) => boolean;
  canReopen: () => boolean;
  reopen: () => Promise<boolean>;
  reset: () => void;
  subscribe: (listener: () => void) => () => void;
};

function isOwnedCallback(callbackUrl: string): boolean {
  try {
    const callback = new URL(callbackUrl);
    const isDevelopment =
      callback.origin === DEVELOPMENT_CALLBACK_ORIGIN &&
      callback.pathname === "/auth/callback";
    const isPackaged =
      callback.protocol === "exec:" &&
      callback.hostname === "auth" &&
      callback.pathname === "/callback";
    return (
      (isDevelopment || isPackaged) &&
      !callback.username &&
      !callback.password &&
      !callback.hash &&
      callback.search.length > 1
    );
  } catch {
    return false;
  }
}

/**
 * Adapts Clerk's desktop OAuth transport to Exec's validated Tauri callback.
 * Clerk owns the attempt and consumes the callback in the same WebView client.
 * Native code transports the URL only and never reads or persists its secrets.
 */
export function createClerkOAuthTransport(
  dependencies: OAuthTransportDependencies,
): ClerkDesktopOAuth {
  let pending: PendingCallback | null = null;
  let verificationUrl: string | null = null;
  const listeners = new Set<() => void>();

  const notify = (): void => listeners.forEach((listener) => listener());

  const transport: OAuthTransport = {
    getRedirectUrl: dependencies.getRedirectUrl,
    open: async (url) => {
      if (pending) throw new Error("oauth_in_progress");

      verificationUrl = url.toString();
      notify();
      let rejectCallback: (error: Error) => void = () => undefined;
      const callback = new Promise<OAuthTransportResult>((resolve, reject) => {
        pending = { resolve, reject };
        rejectCallback = reject;
      });

      try {
        await dependencies.openExternalUrl(verificationUrl);
      } catch (error) {
        pending = null;
        verificationUrl = null;
        notify();
        rejectCallback(
          error instanceof Error ? error : new Error("oauth_browser_open_failed"),
        );
      }

      return callback;
    },
  };

  return {
    transport,
    acceptCallback(callbackUrl) {
      if (!pending || !isOwnedCallback(callbackUrl)) return false;
      const current = pending;
      pending = null;
      current.resolve({ callbackUrl });
      return true;
    },
    canReopen: () => verificationUrl !== null,
    async reopen() {
      if (!verificationUrl) return false;
      await dependencies.openExternalUrl(verificationUrl);
      return true;
    },
    reset() {
      const current = pending;
      pending = null;
      verificationUrl = null;
      notify();
      current?.reject(new Error("oauth_cancelled"));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * Both redirect targets must be the native callback (the OS-registered deep link
 * in packaged builds, the loopback in development). Clerk's Frontend API returns
 * the browser - and the `rotating_token_nonce` - to `action_complete_redirect_url`
 * (`redirectUrlComplete`) once a session is created. Pointing that at a web URL
 * sends the nonce to a page the desktop app never sees, stranding the sign-in.
 * The native callback keeps the completion, and its nonce, on the transport the
 * app is waiting on. `redirectUrl` is also set for the non-transport path even
 * though Clerk's native transport overrides it with `getRedirectUrl()`.
 */
export function clerkOAuthFlowParams(
  provider: ClerkOAuthProvider,
  nativeCallbackUrl: string,
) {
  return {
    strategy:
      provider === "github"
        ? ("oauth_github" as const)
        : ("oauth_google" as const),
    redirectUrl: nativeCallbackUrl,
    redirectUrlComplete: nativeCallbackUrl,
  };
}
