import { useEffect, useReducer } from "react";
import type { Editor } from "@exec-studio/core/editor";

/** Document presentation ignores navigation unless the consuming UI needs the viewport. */
export function useEditorRevision(editor: Editor | null, options?: { viewport?: boolean }): number {
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const viewport = options?.viewport === true;
  useEffect(() => {
    if (!editor) return;
    const stops = [
      editor.onEditorEvent("selection:changed", refresh),
      editor.onEditorEvent("page:changed", refresh),
      editor.onEditorEvent("tool:changed", refresh),
      editor.onEditorEvent("node:updated", refresh),
      editor.onEditorEvent("node:created", refresh),
      editor.onEditorEvent("node:reordered", refresh),
      editor.onEditorEvent("node:reparented", refresh),
      editor.onEditorEvent("node:deleted", refresh),
      editor.onEditorEvent("graph:replaced", refresh),
    ];
    if (viewport) stops.push(editor.onEditorEvent("viewport:changed", refresh));
    return () => stops.forEach((stop) => stop());
  }, [editor, viewport]);
  return revision;
}
