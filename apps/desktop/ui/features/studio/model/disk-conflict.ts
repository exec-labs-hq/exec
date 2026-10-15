import type {
  CanvasDiskConflict,
  StudioConflictState,
} from "./project-view.js";

export function canvasDiskConflict(
  conflict: StudioConflictState,
): CanvasDiskConflict {
  return {
    files: conflict.externalChangedFiles,
    readOnlyPageIds: conflict.mergeConflicts.map((item) => item.pageId),
  };
}
