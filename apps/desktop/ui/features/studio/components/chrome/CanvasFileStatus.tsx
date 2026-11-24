import { useState } from "react";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import { fileOperationNotice } from "../../model/export-targets.js";
import { formatImportToast } from "../../model/import-notice.js";
import { useExportScope } from "../../runtime/export-scope.js";
import { CanvasImportToast } from "./CanvasImportToast.js";

/**
 * The one place a native file action's failure is reported (export, import), whichever surface
 * started it: a context or canvas menu closes the moment it is used, so it cannot show the result
 * itself. Successes need no words - the file is saved or the layers appear. A dismissed failure
 * stays dismissed; the next action starts a new status.
 */
export function CanvasFileStatus(_props: { offset?: boolean } = {}) {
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
  return <ErrorNotice title={notice.text} onDismiss={() => setDismissed(status)} />;
}
