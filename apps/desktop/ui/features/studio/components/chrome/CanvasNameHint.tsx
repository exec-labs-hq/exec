import { useEffect, useRef } from "react";
import { IconAction } from "../../../../components/IconAction.js";
import { XGlyph } from "../../../../components/icons/index.js";
import type { NameRequest } from "../../runtime/name-requests.js";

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
  const rootRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    const doc = rootRef.current?.ownerDocument ?? document;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismissRef.current();
    };
    doc.addEventListener("keydown", handleKeyDown, true);
    return () => doc.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  return (
    <div
      ref={rootRef}
      role="status"
      className="absolute inset-x-0 top-full z-30 mt-2 flex min-w-52 flex-col gap-1.5 rounded-card border border-border-strong bg-floating-panel p-2.5 type-caption text-muted-foreground shadow-floating"
    >
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate">
          {issue.kind === "untitled" ? "Name it to save" : `"${title}" is taken`}
        </span>
        <IconAction size="compact" label="Dismiss" icon={XGlyph} onClick={onDismiss} hasTooltip={false} />
      </div>
      {issue.kind === "taken" && (
        <button
          type="button"
          className="inline-flex h-7 w-full items-center justify-start rounded-sm px-2 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          // Keep focus in the title field, so using the suggestion never counts as leaving it.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onUse(issue.suggestion)}
        >
          <span className="truncate">{`Use "${issue.suggestion}"`}</span>
        </button>
      )}
    </div>
  );
}
