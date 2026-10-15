import { useCallback, useRef } from "react";
import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import type { StudioSession } from "./project-session.js";
import { useStudioWorkspace } from "./workspace-context.js";

/** The CURRENT live session for this tab, read at call time with the render-only lookup (never allocates). */
export function useLiveSession(tab: CanvasWorkspaceTab): () => StudioSession | null {
  const owner = useStudioWorkspace();
  const latest = useRef(tab);
  latest.current = tab;
  return useCallback(() => owner.lookup(latest.current), [owner]);
}

/** Synchronous edit authority; handlers call this, never React's canEdit value alone. */
export function useCanEdit(tab: CanvasWorkspaceTab): () => boolean {
  const live = useLiveSession(tab);
  return useCallback(() => live()?.getCanEdit() ?? false, [live]);
}
