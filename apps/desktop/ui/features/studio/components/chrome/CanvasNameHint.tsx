import { X } from "lucide-react";
import type { NameRequest } from "../../runtime/name-requests.js";
import { ChromeButton } from "./ChromeButton.js";

/**
 * Sits under the title bar, exactly as wide as it, while a save is waiting for a name. A taken name offers
 * the next free one; the close button dismisses the hint without changing anything.
 */
export function CanvasNameHint({ request, title, onUse, onDismiss }: {
  request: NameRequest;
  title: string;
  onUse: (suggestion: string) => void;
  onDismiss: () => void;
}) {
  const { issue } = request;
  return (
    <div role="status" className="absolute inset-x-0 top-full z-10 mt-2 flex flex-col gap-1 rounded-card border border-border bg-canvas-panel p-1.5 pl-2.5 type-caption text-muted-foreground shadow-canvas-panel">
      <div className="flex items-center gap-1">
        <span className="min-w-0 flex-1 truncate" title={issue.kind === "taken" ? title : undefined}>
          {issue.kind === "untitled" ? "Name it to save" : `"${title}" is taken`}
        </span>
        <ChromeButton size="compact" aria-label="Dismiss" tooltip="Dismiss" onClick={onDismiss}><X size={12} /></ChromeButton>
      </div>
      {issue.kind === "taken" && (
        <ChromeButton size="barText" className="mr-1 justify-start px-1.5 text-foreground"
          // Keep focus in the title field, so using the suggestion never counts as leaving it.
          onMouseDown={(event) => event.preventDefault()} onClick={() => onUse(issue.suggestion)}>
          <span className="truncate">{`Use "${issue.suggestion}"`}</span>
        </ChromeButton>
      )}
    </div>
  );
}
