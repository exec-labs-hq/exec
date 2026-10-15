import { useState } from "react";
import { X } from "lucide-react";
import { fileOperationNotice } from "../../model/export-targets.js";
import { useExportScope } from "../../runtime/export-scope.js";
import { ChromeButton } from "./ChromeButton.js";

/**
 * The one place a native file action's failure is reported (export, import), whichever surface
 * started it: a context or canvas menu closes the moment it is used, so it cannot show the result
 * itself. Successes need no words - the file is saved or the layers appear. A dismissed failure
 * stays dismissed; the next action starts a new status.
 */
export function CanvasFileStatus() {
  const scope = useExportScope();
  const [dismissed, setDismissed] = useState<unknown>(null);
  const status = scope?.status ?? null;
  const notice = fileOperationNotice(scope?.action ?? null, status);
  if (notice?.tone !== "error" || status === dismissed) return null;
  return (
    <p
      role="alert"
      className="pointer-events-auto absolute left-1/2 top-13 flex -translate-x-1/2 items-center gap-1 rounded-card border border-border bg-canvas-panel py-1 pl-2.5 pr-1 type-caption text-destructive shadow-canvas-panel"
    >
      <span>{notice.text}</span>
      <ChromeButton size="compact" aria-label="Dismiss" tooltip="Dismiss" onClick={() => setDismissed(status)}>
        <X size={12} />
      </ChromeButton>
    </p>
  );
}
