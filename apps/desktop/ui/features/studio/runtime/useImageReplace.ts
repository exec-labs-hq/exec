import { useRef, useState } from "react";
import { replaceImage } from "../api/media-replace.js";
import type { StudioProjectView } from "../model/project-view.js";
import { useExportScope } from "./export-scope.js";
export const REPLACE_REFUSED = "This canvas can't be changed right now.";
export const REPLACE_FAILED = "This image could not be replaced. Try again.";
/**
 * Replace one exact IMAGE fill through the native dialog (contracts 2.3). The target is the
 * node, fill index and the hash the row currently shows; native and the host repeat every
 * check. Settling input is async, so edit authority is read again AFTER it, immediately before
 * dispatch: a false answer refuses visibly and starts nothing. No success is reported here:
 * completion arrives through the shared file-operation owner and the authoritative update.
 */
export function useImageReplace(
  view: StudioProjectView,
  getCanEdit: () => boolean,
  onSettle: () => Promise<void>,
) {
  const scope = useExportScope();
  const [error, setError] = useState<string | null>(null);
  const flight = useRef(false);
  const replace = async (
    nodeId: string,
    fillIndex: number,
    expectedHash: string,
  ) => {
    setError(null);
    if (!scope || flight.current) return;
    if (!getCanEdit()) {
      setError(REPLACE_REFUSED);
      return;
    }
    flight.current = true;
    try {
      await onSettle();
      if (!getCanEdit()) {
        setError(REPLACE_REFUSED);
        return;
      }
      await scope.start("replace_image", () =>
        replaceImage({
          project_id: scope.projectId,
          client_id: view.clientId,
          replace: { nodeId, fillIndex, expectedHash },
        }),
      );
    } catch {
      setError(REPLACE_FAILED);
    } finally {
      flight.current = false;
    }
  };
  return { replace, error };
}
