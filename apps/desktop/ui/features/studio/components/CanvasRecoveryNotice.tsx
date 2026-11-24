import { ErrorNotice } from "../../../components/ErrorNotice.js";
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
    <>
      {entries.map((entry) =>
        entry.state === "closed" ? (
          <ErrorNotice
            key={entry.projectId}
            status="info"
            title={`${entry.title} was saved and closed for a workspace change.`}
            description="Close its tab and open it again."
          />
        ) : (
          <ErrorNotice
            key={entry.projectId}
            title={`Changes to ${entry.title} could not be saved.`}
            action={{ label: "Try again", onClick: () => onRetry(entry.projectId) }}
          />
        ),
      )}
    </>
  );
}
