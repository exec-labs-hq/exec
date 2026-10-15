import type { Editor, EditorState } from "@exec-studio/core/editor";
import type { CanvasPresentationTheme } from "../types";

/** Presentation colors never become authored document or history state. */
export function createPresentationState(
  editor: Pick<Editor, "state">,
  getTheme?: () => CanvasPresentationTheme | null,
): () => EditorState {
  return () => {
    const theme = getTheme?.();
    return theme
      ? { ...editor.state, pageColor: theme.floor, rulerTheme: theme.rulers }
      : editor.state;
  };
}
