import "../styles/index.css";
import { ClerkFailed, ClerkLoading, Show } from "@clerk/react";
import { useSignIn } from "@clerk/react/legacy";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppTheme } from "../components/AppTheme.js";
import { ClerkSessionBridge } from "../app/providers/ClerkSessionBridge.js";
import {
  installClerkDesktopBridge,
  resetClerkDesktopClient,
} from "../platform/clerk/clerk-desktop-bridge.js";
import { installClerkFapiTransport } from "../platform/clerk/clerk-fapi-transport.js";
import { TauriClerkProvider } from "../app/providers/TauriClerkProvider.js";
import { ExecWordmark } from "../components/ExecWordmark.js";
import { LoadingIndicator } from "../components/LoadingIndicator.js";
import {
  clerkOAuthFlowParams,
  createClerkOAuthTransport,
} from "../platform/clerk/clerk-oauth.js";
import {
  clerkOAuthCallbackUrl,
  takeClerkOAuthCallback,
} from '../platform/tauri/auth.js';
import { openExternalUrl } from '../platform/tauri/window.js';
import { useCoreEvent } from "../components/hooks/index.js";
import { ProviderButton } from "./ProviderButton.js";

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
    <main className="flex min-h-screen w-full items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-[360px] flex-col items-center justify-center text-center">
        <ExecWordmark className="mx-auto" />
        <p className="mt-3 type-caption text-muted-foreground">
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
    <main className="flex min-h-screen w-full items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-[360px] flex-col items-center justify-center text-center">
        <ExecWordmark className="mx-auto" />
        <div className="mt-3 flex items-center justify-center">
          {failed ? (
            <div className="flex flex-col items-center justify-center gap-3">
              <p className="type-caption text-destructive" role="alert">
                Sign-in isn't available right now. Please try again.
              </p>
              <button
                type="button"
                disabled={retrying}
                onClick={() => void retry()}
                className="type-button flex h-9 items-center justify-center rounded-sm border border-border bg-card px-3.5 text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong disabled:cursor-wait disabled:opacity-60"
              >
                Try again
              </button>
            </div>
          ) : (
            <LoadingIndicator
              label="Preparing secure sign-in"
              className="justify-center text-center type-caption text-muted-foreground"
            />
          )}
        </div>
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

const root = document.getElementById("root");
if (!root) throw new Error("auth: missing #root");
createRoot(root).render(
  <StrictMode>
    <AppTheme mode="dark">
      <AuthApp />
    </AppTheme>
  </StrictMode>,
);
