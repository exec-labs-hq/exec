import "../styles/index.css";
import { ClerkFailed, ClerkLoading, Show } from "@clerk/react";
import { useSignIn } from "@clerk/react/legacy";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppTheme } from "../components/AppTheme.js";
import { ClerkSessionBridge } from "../app/providers/ClerkSessionBridge.js";
import {
  installClerkDesktopBridge,
} from "../platform/clerk/clerk-desktop-bridge.js";
import { installClerkFapiTransport } from "../platform/clerk/clerk-fapi-transport.js";
import { createLogger, installGlobalErrorLogging } from "../platform/logging/index.js";
import { TauriClerkProvider } from "../app/providers/TauriClerkProvider.js";
import { AnimatedExecWordmark } from "../components/brand/AnimatedExecWordmark.js";
import { ErrorNotice } from "../components/ErrorNotice.js";
import { LoadingIndicator } from "../components/LoadingIndicator.js";
import { PillLoaderStatus } from "../components/PillLoaderStatus.js";
import {
  clerkOAuthFlowParams,
  createClerkOAuthTransport,
} from "../platform/clerk/clerk-oauth.js";
import {
  clerkOAuthCallbackUrl,
  takeClerkOAuthCallback,
} from '../platform/tauri/auth.js';
import { openExternalUrl, revealAuthWindow } from '../platform/tauri/window.js';
import { useCoreEvent } from "../components/hooks/index.js";
import { ProviderButton } from "./ProviderButton.js";
import { AuthProviderState } from './AuthProviderState.js';

const log = createLogger("auth");
installGlobalErrorLogging("auth-window");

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
  log.error("VITE_CLERK_PUBLISHABLE_KEY is not configured");
}

function MissingConfiguration(): React.JSX.Element {
  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-[360px] flex-col items-center justify-center text-center">
        <AnimatedExecWordmark className="mx-auto mb-2" />
        <ErrorNotice persistent title="Sign-in isn't available right now. Please try again." />
      </section>
    </main>
  );
}

const OAUTH_RECOVERY_COPY = "Sign-in couldn't be completed. Please try signing in again.";

function AuthApp(): React.JSX.Element {
  const [callbackError, setCallbackError] = useState<string | null>(null);
  if (!publishableKey) return <MissingConfiguration />;
  return (
    <TauriClerkProvider
      publishableKey={publishableKey}
      signInFallbackRedirectUrl={authBaseUrl()}
      signUpFallbackRedirectUrl={authBaseUrl()}
    >
      <ClerkSessionBridge />
      <ReloadOnAuthSessionChange />
      <NativeOAuthCallbackBridge onCallbackError={setCallbackError} />
      <ClerkLoading>
        <AuthProviderState state="loading" />
      </ClerkLoading>
      <ClerkFailed>
        <RevealAuthWindow />
        <AuthProviderState state="error" />
      </ClerkFailed>
      <Show when="signed-out">
        <RevealAuthWindow />
        <OAuthSignIn
          callbackError={callbackError}
          onClearCallbackError={() => setCallbackError(null)}
        />
      </Show>
      <Show when="signed-in">
        <main className="grid min-h-screen place-items-center bg-background text-sm text-muted-foreground">
          <PillLoaderStatus label="Opening Exec" />
        </main>
      </Show>
    </TauriClerkProvider>
  );
}

/** The window starts hidden; mounting this means a sign-in or error screen is ready to show. */
function RevealAuthWindow(): null {
  useEffect(() => { void revealAuthWindow().catch(() => undefined); }, []);
  return null;
}

/** Reload the auth window when the native session changes so a sign-out
 * elsewhere returns this window to the sign-in screen instead of leaving its
 * stale signed-in state. Reloading after this window's own sign-in is a
 * harmless no-op. */
function ReloadOnAuthSessionChange(): null {
  useCoreEvent("auth:session-changed", () => window.location.reload());
  return null;
}

function NativeOAuthCallbackBridge({
  onCallbackError,
}: {
  onCallbackError: (error: string | null) => void;
}): null {
  const accept = (callbackUrl: string): void => {
    if (desktopOAuth.acceptCallback(callbackUrl)) {
      onCallbackError(null);
      return;
    }
    log.warn("Ignored an unexpected native OAuth callback");
    desktopOAuth.reset();
    onCallbackError(OAUTH_RECOVERY_COPY);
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
      .catch(() => {
        log.error("Could not restore the pending OAuth callback");
        onCallbackError(OAUTH_RECOVERY_COPY);
      });
  }, []);
  return null;
}

function OAuthSignIn({
  callbackError,
  onClearCallbackError,
}: {
  callbackError: string | null;
  onClearCallbackError: () => void;
}): React.JSX.Element {
  const { isLoaded, signIn } = useSignIn();
  const [activeProvider, setActiveProvider] = useState<
    "github" | "google" | null
  >(null);
  const [canReopen, setCanReopen] = useState(desktopOAuth.canReopen());
  const [message, setMessage] = useState<{
    kind: "status" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (callbackError) setActiveProvider(null);
  }, [callbackError]);

  const authenticate = async (provider: "github" | "google"): Promise<void> => {
    if (!isLoaded) return;
    if (activeProvider) {
      if (activeProvider === provider && canReopen) {
        try {
          await desktopOAuth.reopen();
        } catch {
          setMessage({
            kind: "error",
            text: "Couldn't open your browser for sign-in. Try again.",
          });
        }
      }
      return;
    }
    onClearCallbackError();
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
      log.error("Could not start provider sign-in");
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

  const displayedMessage = callbackError
    ? { kind: "error" as const, text: callbackError }
    : message;

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <section className="flex w-full max-w-2xl flex-col items-start gap-3 text-left">
        <AnimatedExecWordmark className="mb-2" />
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
        {displayedMessage && (displayedMessage.kind === "error" ? (
          <ErrorNotice
            title={displayedMessage.text}
            onDismiss={() => {
              onClearCallbackError();
              setMessage((current) => (current?.kind === "error" ? null : current));
            }}
          />
        ) : (
          <LoadingIndicator label={displayedMessage.text} className="type-caption text-muted-foreground" />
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
