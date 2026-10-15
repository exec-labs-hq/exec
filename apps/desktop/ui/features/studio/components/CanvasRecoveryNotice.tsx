import type { RecoveryEntry } from "../runtime/workspace-owner.js";

/**
 * Manual recovery only: a failed save or close is retried by the person. A closed
 * canvas (saved before a workspace change) is never rebound automatically.
 */
export function CanvasRecoveryNotice({
  entries,
  onRetry,
}: {
  entries: readonly RecoveryEntry[];
  onRetry: (projectId: string) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <div
      role="alert"
      className="fixed bottom-4 left-1/2 z-[90] flex max-h-[50vh] w-[min(420px,calc(100vw-32px))] -translate-x-1/2 flex-col gap-1 overflow-y-auto rounded-card border border-border-strong bg-floating-panel p-2 shadow-floating"
    >
      {entries.map((entry) => (
        <div
          key={entry.projectId}
          className="flex items-center gap-3 px-1 type-caption text-foreground"
        >
          <span className="min-w-0 flex-1 truncate">
            {entry.state === "closed"
              ? `${entry.title} was saved and closed for a workspace change. Close its tab and open it again.`
              : `Changes to ${entry.title} could not be saved.`}
          </span>
          {entry.state !== "closed" && (
            <button
              type="button"
              title="Retry"
              className="rounded-sm px-2 py-1 type-button text-foreground outline-none interactive-surface focus-visible:ring-1 focus-visible:ring-primary"
              onClick={() => onRetry(entry.projectId)}
            >
              Try again
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
