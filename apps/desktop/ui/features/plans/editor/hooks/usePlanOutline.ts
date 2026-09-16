/** Final Plan editor outline ownership.
 * The plan's navigable structure, held once for every surface that shows it.
 *
 * The rail's Contents group and the narrow-window Contents menu are the same
 * list in two places. Deriving it twice would let the two disagree about the
 * same document, and a scroll-spy running twice would cost two listeners for
 * one answer, so the page owns it and both surfaces read it.
 *
 * Navigation moves the viewport and nothing else. `scrollToHeading` does not
 * touch the selection or take focus, because someone clicking through sections
 * is reading, and being dropped into edit mode is not something they asked for.
 *
 * Either half of the document can be the one on screen, and only one of them is
 * mounted at a time, so navigation asks the rendered view first and falls back
 * to the editor. Both address a section the same way, because both derive that
 * address from the same function.
 */
import { useCallback, useState } from "react";
import { EMPTY_STRUCTURE, type CanvasApi, type CanvasStructure } from '../../../workspace/documents/canvas/public.js';
import type { PreviewApi } from '../../../workspace/documents/markdown/public.js';

export interface PlanOutline {
  structure: CanvasStructure;
  /** Address of the section currently under the top of the viewport. */
  activeHeading: string | null;
  onStructureChange: (structure: CanvasStructure) => void;
  onActiveHeadingChange: (address: string | null) => void;
  /** Scroll a section into view without moving the caret. */
  selectHeading: (address: string) => void;
}

export function usePlanOutline(
  editorRef: { current: CanvasApi | null },
  previewRef: { current: PreviewApi | null },
): PlanOutline {
  const [structure, setStructure] = useState<CanvasStructure>(EMPTY_STRUCTURE);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);

  const selectHeading = useCallback(
    (address: string): void => {
      if (previewRef.current?.scrollToHeading(address)) return;
      editorRef.current?.scrollToHeading(address);
    },
    [editorRef, previewRef],
  );

  return {
    structure,
    activeHeading,
    onStructureChange: setStructure,
    onActiveHeadingChange: setActiveHeading,
    selectHeading,
  };
}
