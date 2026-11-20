import type { Editor, EditorState } from "@exec-studio/core/editor";
import { drawingPageBackground } from "@exec-studio/core/sketch";
import type { CanvasPresentationTheme } from "../types";

/** Presentation colors never become authored document or history state. */
export function createPresentationState(
  editor: Pick<Editor, "state" | "graph">,
  getTheme?: () => CanvasPresentationTheme | null,
): () => EditorState {
  return () => {
    const theme = getTheme?.();
    const color = drawingPageBackground(editor.graph.getNode(editor.state.currentPageId));
    if (!theme && !color) return editor.state;
    return {
      ...editor.state,
      pageColor: color ?? theme?.floor ?? editor.state.pageColor,
      rulerTheme: theme?.rulers ?? editor.state.rulerTheme,
    };
  };
}
