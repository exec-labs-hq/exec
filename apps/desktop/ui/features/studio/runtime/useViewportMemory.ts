import { useEffect } from "react";
import type { Editor } from "@exec-studio/core/editor";
import { recallViewport, rememberViewport } from "./viewport-memory.js";

/**
 * Once the surface is measured, shows each page where the person left it, or fitted to its content the first
 * time (an empty page keeps the default view). Every viewport change is remembered under the tab and page.
 */
export function useViewportMemory({ tabId, editor, ready }: { tabId: string; editor: Editor | null; ready: boolean }) {
  useEffect(() => {
    if (!editor || !ready) return;
    let applied: string | null = null;
    let fitted = false;
    const key = () => `${tabId}:${editor.state.currentPageId}`;
    const hasContent = () => editor.graph.getChildren(editor.state.currentPageId).length > 0;
    const apply = () => {
      const current = key();
      applied = current;
      const saved = recallViewport(current);
      if (!saved) {
        fitted = hasContent();
        if (fitted) editor.zoomToFit();
        return;
      }
      fitted = true;
      editor.zoomToLevel(saved.zoom);
      editor.pan(saved.panX - editor.state.panX, saved.panY - editor.state.panY);
    };
    const fitFirstContent = () => {
      if (!fitted && applied === key() && !recallViewport(applied) && hasContent()) {
        fitted = true;
        editor.zoomToFit();
      }
    };
    apply();
    // Nothing is saved until the page's own view has been applied, so a page switch never records the old page's view.
    const stopViewport = editor.onEditorEvent("viewport:changed", (view) => {
      if (applied === key()) {
        fitted = true;
        rememberViewport(applied, view);
      }
    });
    const stopReordered = editor.onEditorEvent("node:reordered", fitFirstContent);
    const stopReparented = editor.onEditorEvent("node:reparented", fitFirstContent);
    const stopPage = editor.onEditorEvent("page:changed", apply);
    return () => {
      stopViewport();
      stopReordered();
      stopReparented();
      stopPage();
    };
  }, [tabId, editor, ready]);
}
