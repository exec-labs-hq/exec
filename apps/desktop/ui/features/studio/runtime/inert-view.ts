import type { StudioProjectView } from "../model/project-view.js";
import { EMPTY_HISTORY } from "./project-history.js";

/**
 * The view shown while no session is admitted for a pane: no editor or project,
 * never editable, and no native operation. `retry` re-runs admission only.
 */
export function inertProjectView(
  state: "loading" | "failed",
  retry: () => Promise<void>,
): StudioProjectView {
  return {
    state,
    project: null,
    editor: null,
    clientId: "",
    canEdit: false,
    saveError: null,
    diskConflict: null,
    history: EMPTY_HISTORY,
    retry,
    resolveConflict: async () => {},
  };
}
