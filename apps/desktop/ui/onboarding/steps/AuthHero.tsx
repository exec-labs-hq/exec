/** Shared onboarding/returning-account sign-in stage.
 * Auth behavior (state machine, IPC) lives in shared/auth/AuthPanel; this file
 * owns the presentation: a black backdrop with a floating white card — `exec`
 * wordmark, serif headline, Google/GitHub provider buttons, and a playable
 * pixel Tetris panel filling the card's right side (edge-to-edge, no border).
 */
import { useCallback, useState } from "react";
import { useAuthController } from "../../shared/auth/AuthPanel.js";
import type { AuthView } from "../../shared/events.js";
import { PlayablePixelTetris } from "../../shared/tetris/PlayablePixelTetris.js";
import { quitExec, startGoogleAuth } from "../../shared/ipc.js";
import {
  KEYCHAIN_RECOVERY_COPY,
  needsKeychainAccessRecovery,
} from "../../shared/auth/recovery.js";
// Official black `exec` pixel wordmark (transparent background). The canonical
// brand asset pack lives in src-tauri/icons/ next to the bundled app icons so
// every exec mark ships from one place.
import execWordmarkBlack from "../../../src-tauri/icons/text-only-black/exec-text-only-black-512x512.png";

/** Black `exec` wordmark for light surfaces, from the official asset pack.
 * The PNG is a square canvas with the lettering centered (content ≈ 232×52 of
 * 256), so it's rendered as a cover background on a wordmark-aspect box —
 * cropping the transparent padding without any layout hacks. */
function ExecWordmark(): React.JSX.Element {
  return (
    <span
      role="img"
      aria-label="exec"
      className="block h-[15px] w-[67px] bg-center bg-no-repeat"
      style={{
        backgroundImage: `url(${execWordmarkBlack})`,
        backgroundSize: "110.3% auto",
      }}
    />
  );
}

function GoogleLogo(): React.JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

function GithubLogo(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="#0a0a0a"
      aria-hidden="true"
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

/** Check glyph shown inside the success card's badge. */
function CheckGlyph(): React.JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 12.5l4.2 4.2L19 7"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Success state. Mirrors the sign-in card chrome exactly - same wordmark,
 * serif heading, muted subtext, and control geometry - so the finish screen
 * reads as one continuous surface with the rest of the auth flow. */
function SuccessCard({
  view,
  context,
  onContinue,
}: {
  view: AuthView;
  context: "onboarding" | "returning";
  onContinue: () => void;
}): React.JSX.Element {
  const email = view.user?.email;
  const label = context === "returning" ? "Return to exec" : "Continue to exec";
  return (
    <section className="flex min-h-0 flex-col px-10 py-9 sm:px-12">
      <ExecWordmark />

      <div className="my-auto w-full max-w-[400px] pb-10 pt-8">
        <span className="grid size-[34px] place-items-center rounded-full bg-[#0a0a0a] text-white">
          <CheckGlyph />
        </span>
        <h1
          className="mt-6 text-[40px] font-medium leading-[1.05] tracking-[-0.015em] text-[#0a0a0a]"
          style={{
            fontFamily:
              "'Iowan Old Style', 'Palatino', Georgia, 'Times New Roman', serif",
          }}
        >
          You’re in
        </h1>
        <p
          className="mt-3.5 text-[14.5px] leading-[1.55] text-[#71717a]"
          aria-live="polite"
        >
          {email ? (
            <>
              Signed in as{" "}
              <span className="font-medium text-[#3f3f46]">{email}</span>. You
              can head back into exec now.
            </>
          ) : (
            "Your account is ready. You can head back into exec now."
          )}
        </p>

        <button
          type="button"
          onClick={onContinue}
          className="mt-8 flex h-[52px] w-full items-center justify-center rounded-[12px] bg-[#0a0a0a] text-[14px] font-medium text-white shadow-[0_1px_2px_rgba(0,0,0,0.08)] transition-all duration-150 hover:bg-[#1a1a1a] hover:-translate-y-px active:translate-y-0"
        >
          {label}
        </button>
      </div>

      <p className="text-[12.5px] leading-[1.6] text-[#a1a1aa]">
        Secured by exec. You can close this window anytime.
      </p>
    </section>
  );
}

const PROVIDER_BTN =
  "group flex h-[38px] w-full items-center justify-center gap-[8px] rounded-[8px] border border-[#e4e4e7] bg-white text-[13px] font-medium text-[#18181b] tracking-[-0.01em] transition-all duration-150 hover:border-[#c8c8d0] hover:bg-[#fafafa] active:scale-[0.99] active:bg-[#f4f4f5] disabled:cursor-default disabled:opacity-40";

/** A denied credential-store request is not ordinary sign-in failure.
 * Keep the user in this blocking surface until they explicitly retry or quit. */
function KeychainRecoveryCard({
  onRetryKeychain,
}: {
  onRetryKeychain: () => Promise<AuthView>;
}): React.JSX.Element {
  const [retrying, setRetrying] = useState(false);

  const retry = async (): Promise<void> => {
    setRetrying(true);
    try {
      await onRetryKeychain();
    } catch {
      // The native auth service republishes the safe recovery state on failure.
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section className="flex min-h-0 flex-col px-10 py-9 sm:px-12" aria-live="polite">
      <ExecWordmark />
      <div className="my-auto w-full max-w-[400px] pb-10 pt-8">
        <span className="grid size-[34px] place-items-center rounded-full bg-[#0a0a0a] text-white">!</span>
        <h1
          className="mt-6 text-[36px] font-medium leading-[1.06] tracking-[-0.02em] text-[#0a0a0a]"
          style={{
            fontFamily:
              "'Iowan Old Style', 'Palatino', Georgia, 'Times New Roman', serif",
          }}
        >
          {KEYCHAIN_RECOVERY_COPY.title}
        </h1>
        <p className="mt-3 max-w-[340px] text-[13.5px] leading-[1.55] text-[#71717a]">
          {KEYCHAIN_RECOVERY_COPY.description}
        </p>
        <div className="mt-7 flex gap-2">
          <button
            type="button"
            className="flex h-[42px] flex-1 items-center justify-center rounded-[8px] bg-[#0a0a0a] text-[13px] font-medium text-white transition-all duration-150 hover:bg-[#1a1a1a] disabled:cursor-default disabled:opacity-50"
            disabled={retrying}
            onClick={() => void retry()}
          >
            {retrying ? "Checking access…" : KEYCHAIN_RECOVERY_COPY.retry}
          </button>
          <button
            type="button"
            className="flex h-[42px] flex-1 items-center justify-center rounded-[8px] border border-[#e4e4e7] bg-white text-[13px] font-medium text-[#18181b] transition-all duration-150 hover:bg-[#fafafa]"
            onClick={() => void quitExec()}
          >
            {KEYCHAIN_RECOVERY_COPY.quit}
          </button>
        </div>
      </div>
      <p className="text-[12.5px] leading-[1.6] text-[#a1a1aa]">
        Your information stays protected on this device.
      </p>
    </section>
  );
}

/** The white sign-in card: heading, provider buttons, status, fine print. */
function SignInCard({
  view,
  context,
}: {
  view: AuthView;
  context: "onboarding" | "returning";
}): React.JSX.Element {
  const [githubNotice, setGithubNotice] = useState(false);

  const signing = view.phase === "signing_in";
  const expired = view.reason === "session_absolute_expired";
  const heading = context === "returning" ? "Welcome back" : "Get started";
  const sub = signing
    ? "Finish signing in with Google in your browser — exec will continue automatically."
    : expired
      ? "Your secure session has expired. Sign in again to continue."
      : "Sign in with Google or GitHub to continue with exec";

  return (
    <section className="flex min-h-0 flex-col px-10 py-9 sm:px-12">
      <ExecWordmark />

      <div className="my-auto w-full max-w-[400px] pb-10 pt-8">
        <h1
          className="text-[36px] font-medium leading-[1.06] tracking-[-0.02em] text-[#0a0a0a]"
          style={{
            fontFamily:
              "'Iowan Old Style', 'Palatino', Georgia, 'Times New Roman', serif",
          }}
        >
          {heading}
        </h1>
        <p
          className="mt-3 text-[13.5px] leading-[1.55] text-[#71717a]"
          aria-live="polite"
        >
          {sub}
        </p>

        <div className="mt-7 flex flex-col gap-2">
          <button
            type="button"
            className={PROVIDER_BTN}
            disabled={signing}
            onClick={() => {
              setGithubNotice(false);
              void startGoogleAuth();
            }}
          >
            <GoogleLogo />
            {signing ? "Waiting for Google…" : "Continue with Google"}
          </button>
          <button
            type="button"
            className={`${PROVIDER_BTN} relative`}
            disabled={signing}
            onClick={() => setGithubNotice((v) => !v)}
          >
            <GithubLogo />
            Continue with GitHub
            <span className="absolute right-3 rounded-[4px] bg-[#f4f4f5] px-[5px] py-[1.5px] text-[10px] font-medium tracking-wide text-[#a1a1aa]">
              soon
            </span>
          </button>
        </div>

        {githubNotice && (
          <p
            className="mt-3 text-[12.5px] text-[#71717a]"
            role="status"
          >
            GitHub sign-in is coming soon - use Google for now.
          </p>
        )}
        {view.phase === "error" && (
          <p
            className="mt-4 text-[13.5px] font-semibold text-[#dc2626]"
            role="status"
          >
            {view.message ?? "Sign-in couldn’t be completed. Please try again."}
          </p>
        )}
      </div>

      <p className="text-[12.5px] leading-[1.6] text-[#a1a1aa]">
        By continuing, you agree to our{" "}
        <span className="underline underline-offset-2">Terms of Service</span>{" "}
        and <span className="underline underline-offset-2">Privacy Policy</span>
        .
      </p>
    </section>
  );
}

/** Right-hand panel: the playable pixel Tetris game, flush against the card's
 * right edge with no border of its own. Hidden on narrow windows. */
function GamePanel(): React.JSX.Element {
  return (
    <div className="relative hidden min-h-0 overflow-hidden border-l border-[#f0f0f2] lg:block">
      <PlayablePixelTetris className="absolute inset-0" />
    </div>
  );
}

export function AuthHero({
  active,
  complete: _complete,
  onComplete,
  context = "onboarding",
  authView,
}: {
  active: boolean;
  complete: boolean;
  onComplete: () => void;
  context?: "onboarding" | "returning";
  /** Reuse a root-owned subscription instead of briefly resetting to loading. */
  authView?: AuthView;
}): React.JSX.Element {
  const signedIn = useCallback(() => onComplete(), [onComplete]);
  if (!active) return <section className="hidden" data-step="0" />;
  return (
    // `relative` makes this the positioning context; AuthStage fills it with
    // `absolute inset-0` so its size comes from this element's *used* box, not a
    // width:100% percentage (which WebKit resolves to content-width under the
    // flex-column ancestor, collapsing the card to a strip).
    <section
      className="relative min-h-0 w-full flex-1 step-in"
      data-step="0"
      aria-label="exec sign in"
    >
      <AuthStage authView={authView} context={context} onSignedIn={signedIn} />
    </section>
  );
}

/** Backdrop + floating card. Split from AuthHero so hooks run unconditionally. */
function AuthStage({
  authView,
  context,
  onSignedIn,
}: {
  authView?: AuthView;
  context: "onboarding" | "returning";
  onSignedIn: () => void;
}): React.JSX.Element {
  const { view: liveView, retryKeychainAccess } = useAuthController();
  const view = authView ?? liveView;

  return (
    // absolute inset-0 gives this a definite size (the section's used box), so
    // the card's flex-1 / stretch resolve correctly in WKWebView. Do NOT switch
    // this back to size-full: width:100% collapses to content-width in WebKit
    // because the <main> flex-column ancestor leaves widths indefinite.
    <div className="absolute inset-0 flex min-h-0 items-stretch overflow-hidden rounded-[18px] bg-black p-3 sm:p-4">
      {view.phase === "loading" ? (
        // Credential restoration is intentionally silent. Any terminal
        // keychain failure replaces this surface with explicit recovery actions.
        <div className="flex flex-1" aria-live="polite" />
      ) : needsKeychainAccessRecovery(view) ? (
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-hidden rounded-[12px] bg-white shadow-[0_30px_70px_-24px_rgba(0,0,0,0.9)] lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <KeychainRecoveryCard onRetryKeychain={retryKeychainAccess} />
          <GamePanel />
        </div>
      ) : view.phase === "signed_in" ? (
        <div className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden rounded-[12px] bg-white shadow-[0_30px_70px_-24px_rgba(0,0,0,0.9)]">
          <SuccessCard view={view} context={context} onContinue={onSignedIn} />
        </div>
      ) : (
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-hidden rounded-[12px] bg-white shadow-[0_30px_70px_-24px_rgba(0,0,0,0.9)] lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <SignInCard view={view} context={context} />
          <GamePanel />
        </div>
      )}
    </div>
  );
}
