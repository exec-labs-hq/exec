import { useState } from "react";
import { X } from "lucide-react";
import { fileOperationNotice } from "../../model/export-targets.js";
import { formatImportToast } from "../../model/import-notice.js";
import { useExportScope } from "../../runtime/export-scope.js";
import { CanvasImportToast } from "./CanvasImportToast.js";
import { ChromeButton } from "./ChromeButton.js";

/**
 * The one place a native file action's failure is reported (export, import), whichever surface
 * started it: a context or canvas menu closes the moment it is used, so it cannot show the result
 * itself. Successes need no words - the file is saved or the layers appear. A dismissed failure
 * stays dismissed; the next action starts a new status.
 */
export function CanvasFileStatus({ offset = false }: { offset?: boolean } = {}) {
  const scope = useExportScope();
  const [dismissed, setDismissed] = useState<unknown>(null);
  const status = scope?.status ?? null;
  if (status === dismissed) return null;
  if (scope?.action === "replace_image") {
    const replaceToast = formatImportToast(status, null, "replace");
    if (replaceToast) {
      return <CanvasImportToast toast={replaceToast} onDismiss={() => setDismissed(status)} />;
    }
  }
  const notice = fileOperationNotice(scope?.action ?? null, status);
  if (notice?.tone !== "error") return null;
  return (
    <p
      role="alert"
      className={`pointer-events-auto absolute left-1/2 ${offset ? "top-32" : "top-13"} flex -translate-x-1/2 items-center gap-1 rounded-card border border-border bg-canvas-panel py-1 pl-2.5 pr-1 type-caption text-destructive shadow-canvas-panel`}
    >
      <span>{notice.text}</span>
      <ChromeButton size="compact" aria-label="Dismiss" tooltip="Dismiss" onClick={() => setDismissed(status)}>
        <X size={12} />
      </ChromeButton>
    </p>
  );
}
