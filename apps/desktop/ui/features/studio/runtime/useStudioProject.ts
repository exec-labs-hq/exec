import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import type { StudioProjectView } from "../model/project-view.js";
import { useStudioSession } from "./useStudioSession.js";

/** The existing view-only port; admission and identity matching live in useStudioSession. */
export function useStudioProject(tab: CanvasWorkspaceTab): StudioProjectView {
  return useStudioSession(tab).view;
}
