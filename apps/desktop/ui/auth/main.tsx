import "../styles/index.css";
import { ClerkFailed, ClerkLoading, Show } from "@clerk/react";
import { useSignIn } from "@clerk/react/legacy";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppTheme } from "../shared/AppTheme.js";
import { ClerkSessionBridge } from "../shared/ClerkSessionBridge.js";
import {
  installClerkDesktopBridge,
  resetClerkDesktopClient,
} from "../shared/clerk-desktop-bridge.js";
import { installClerkFapiTransport } from "../shared/clerk-fapi-transport.js";
import { TauriClerkProvider } from "../shared/TauriClerkProvider.js";
import { ExecWordmark } from "../shared/ExecWordmark.js";
import { LoadingIndicator } from "../shared/LoadingIndicator.js";
import {
  clerkOAuthFlowParams,
  createClerkOAuthTransport,
} from "../shared/clerk-oauth.js";
import {
  clerkOAuthCallbackUrl,
  openExternalUrl,
  takeClerkOAuthCallback,
} from "../shared/ipc.js";
import { useCoreEvent } from "../shared/react/index.js";

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;
const authBaseUrl = (): string =>
  `${window.location.origin}${window.location.pathname}`;
const desktopOAuth = createClerkOAuthTransport({
  getRedirectUrl: clerkOAuthCallbackUrl,
  openExternalUrl,
});
installClerkDesktopBridge(desktopOAuth.transport);
if (publishableKey) installClerkFapiTransport(publishableKey);

if (!publishableKey) {
  console.error("[auth] VITE_CLERK_PUBLISHABLE_KEY is not configured");
}

function MissingConfiguration(): React.JSX.Element {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-2xl flex-col items-start gap-5 text-left">
        <ExecWordmark />
        <p className="type-caption text-muted-foreground">
          Sign-in isn't available right now. Please try again.
        </p>
      </section>
    </main>
  );
}

function AuthApp(): React.JSX.Element {
  if (!publishableKey) return <MissingConfiguration />;
  return (
    <TauriClerkProvider
      publishableKey={publishableKey}
      signInFallbackRedirectUrl={authBaseUrl()}
      signUpFallbackRedirectUrl={authBaseUrl()}
    >
      <ClerkSessionBridge />
      <ReloadOnAuthSessionChange />
      <NativeOAuthCallbackBridge />
      <ClerkLoading>
        <AuthProviderState state="loading" />
      </ClerkLoading>
      <ClerkFailed>
        <AuthProviderState state="error" />
      </ClerkFailed>
      <Show when="signed-out">
        <OAuthSignIn />
      </Show>
      <Show when="signed-in">
        <main className="grid min-h-screen place-items-center bg-background text-sm text-muted-foreground">
          <LoadingIndicator label="Opening Exec" />
        </main>
      </Show>
    </TauriClerkProvider>
  );
}

function AuthProviderState({
  state,
}: {
  state: "loading" | "error";
}): React.JSX.Element {
  const failed = state === "error";
  const [retrying, setRetrying] = useState(false);
  const retry = async (): Promise<void> => {
    if (retrying) return;
    setRetrying(true);
    try {
      await resetClerkDesktopClient();
    } finally {
      window.location.reload();
    }
  };
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-2xl flex-col items-start gap-3 text-left">
        <ExecWordmark />
        {failed ? (
          <p className="type-caption text-destructive" role="alert">
            Sign-in isn't available right now. Please try again.
          </p>
        ) : (
          <LoadingIndicator label="Preparing secure sign-in" className="type-caption text-muted-foreground" />
        )}
        {failed && (
          <button
            type="button"
            disabled={retrying}
            onClick={() => void retry()}
            className="type-button flex h-9 items-center justify-center rounded-sm border border-border bg-card px-3.5 text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong disabled:cursor-wait disabled:opacity-60"
          >
            Try again
          </button>
        )}
      </section>
    </main>
  );
}

/** Reload the auth window when the native session changes so a sign-out
 * elsewhere returns this window to the sign-in screen instead of leaving its
 * stale signed-in state. Reloading after this window's own sign-in is a
 * harmless no-op. */
function ReloadOnAuthSessionChange(): null {
  useCoreEvent("auth:session-changed", () => window.location.reload());
  return null;
}

function NativeOAuthCallbackBridge(): null {
  const accept = (callbackUrl: string): void => {
    if (!desktopOAuth.acceptCallback(callbackUrl)) {
      console.error("[auth] Ignored an unexpected native OAuth callback");
    }
  };

  useCoreEvent("auth:oauth-callback", (callbackUrl) => {
    void takeClerkOAuthCallback()
      .catch(() => null)
      .finally(() => accept(callbackUrl));
  });
  useEffect(() => {
    void takeClerkOAuthCallback()
      .then((callbackUrl) => {
        if (callbackUrl) accept(callbackUrl);
      })
      .catch((error: unknown) => {
        console.error(
          "[auth] Could not restore the pending OAuth callback",
          error,
        );
      });
  }, []);
  return null;
}

function OAuthSignIn(): React.JSX.Element {
  const { isLoaded, signIn } = useSignIn();
  const [activeProvider, setActiveProvider] = useState<
    "github" | "google" | null
  >(null);
  const [canReopen, setCanReopen] = useState(desktopOAuth.canReopen());
  const [message, setMessage] = useState<{
    kind: "status" | "error";
    text: string;
  } | null>(null);

  const authenticate = async (provider: "github" | "google"): Promise<void> => {
    if (!isLoaded) return;
    if (activeProvider) {
      if (activeProvider === provider && canReopen) {
        await desktopOAuth.reopen();
      }
      return;
    }
    setActiveProvider(provider);
    desktopOAuth.reset();
    setMessage(null);
    try {
      setMessage({
        kind: "status",
        text: "Preparing secure sign-in...",
      });
      const nativeCallbackUrl = await clerkOAuthCallbackUrl();
      await signIn.authenticateWithRedirect(
        clerkOAuthFlowParams(provider, nativeCallbackUrl),
      );
    } catch {
      console.error("[auth] Could not start provider sign-in");
      setMessage({
        kind: "error",
        text: "Sign-in isn't available right now. Please try again.",
      });
      setActiveProvider(null);
      desktopOAuth.reset();
    }
  };

  useEffect(
    () =>
      desktopOAuth.subscribe(() => setCanReopen(desktopOAuth.canReopen())),
    [],
  );


  useEffect(() => {
    if (!activeProvider || !canReopen) return;
    setMessage({
      kind: "status",
      text: "Finish signing in in your browser. You can return to Exec when you're done.",
    });
  }, [activeProvider, canReopen]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-2xl flex-col items-start gap-3 text-left">
        <ExecWordmark />
        <p className="type-caption text-muted-foreground">
          Build with Exec, from first thought to finished work.
        </p>
        <div className="flex w-full flex-wrap justify-start gap-2.5">
          <ProviderButton
            provider="github"
            active={activeProvider}
            canReopen={canReopen}
            disabled={!isLoaded}
            onClick={authenticate}
          />
          <ProviderButton
            provider="google"
            active={activeProvider}
            canReopen={canReopen}
            disabled={!isLoaded}
            onClick={authenticate}
          />
        </div>
        {message && (message.kind === "error" ? (
          <p className="type-caption text-destructive" role="alert">{message.text}</p>
        ) : (
          <LoadingIndicator label={message.text} className="type-caption text-muted-foreground" />
        ))}
      </section>
    </main>
  );
}

function ProviderButton({
  provider,
  active,
  canReopen,
  disabled,
  onClick,
}: {
  provider: "github" | "google";
  active: "github" | "google" | null;
  canReopen: boolean;
  disabled: boolean;
  onClick: (provider: "github" | "google") => Promise<void>;
}): React.JSX.Element {
  const label = provider === "github" ? "GitHub" : "Google";
  const isActive = active === provider;
  const canReopenProvider = isActive && canReopen;
  return (
    <button
      type="button"
      disabled={disabled || (active !== null && !canReopenProvider)}
      onClick={() => void onClick(provider)}
      autoFocus={provider === "github"}
      className="type-button flex h-9 min-w-44 items-center justify-center gap-2 rounded-sm border border-border bg-card px-3.5 text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong disabled:cursor-wait disabled:opacity-60"
    >
      {isActive && !canReopenProvider
        ? <LoadingIndicator label={`Opening ${label} sign-in`} shade="inherit" visuallyHidden />
        : provider === "github" ? <GitHubMark /> : <GoogleMark />}
      {canReopenProvider
        ? `Open ${label} again`
        : isActive
          ? "Opening browser..."
          : `Sign in with ${label}`}
    </button>
  );
}

function GitHubMark(): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 fill-current"
    >
      <path d="M12 .7a11.5 11.5 0 0 0-3.6 22.4c.6.1.8-.2.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.5-1.4-1.3-1.8-1.3-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-5.7 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.6.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.4-2.8 5.4-5.5 5.7.4.4.8 1.1.8 2.1v3.1c0 .4.2.7.8.6A11.5 11.5 0 0 0 12 .7Z" />
    </svg>
  );
}

function GoogleMark(): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 fill-current"
    >
      <path d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.9h5.4a4.6 4.6 0 0 1-2 3v2.6h3.3c1.9-1.8 2.9-4.4 2.9-7.5Z" />
      <path d="M12 22c2.7 0 5-.9 6.7-2.3l-3.3-2.6c-.9.6-2.1 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3v2.7A10 10 0 0 0 12 22Z" />
      <path d="M6.4 14a6 6 0 0 1 0-3.9V7.3H3a10 10 0 0 0 0 9.4L6.4 14Z" />
      <path d="M12 5.9c1.5 0 2.8.5 3.9 1.5l2.9-2.9A9.7 9.7 0 0 0 3 7.3l3.4 2.7c.8-2.4 3-4.1 5.6-4.1Z" />
    </svg>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("auth: missing #root");
createRoot(root).render(
  <StrictMode>
    <AppTheme mode="dark">
      <AuthApp />
    </AppTheme>
  </StrictMode>,
);
