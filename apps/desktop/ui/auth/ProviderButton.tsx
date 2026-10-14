import { LoadingIndicator } from "../components/LoadingIndicator.js";

export function ProviderButton({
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
      className="type-button flex h-9 min-w-44 items-center justify-center gap-2 rounded-sm border border-border bg-card px-3.5 text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong interactive-surface focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong disabled:cursor-wait disabled:opacity-60"
    >
      {isActive && !canReopenProvider ? (
        <LoadingIndicator
          label={`Opening ${label} sign-in`}
          shade="inherit"
          visuallyHidden
        />
      ) : provider === "github" ? (
        <GitHubMark />
      ) : (
        <GoogleMark />
      )}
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
