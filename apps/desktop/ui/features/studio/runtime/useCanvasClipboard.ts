import { useRef, useState } from 'react';
import { studioClipboardCopy } from '../../../platform/tauri/studio/clipboard.js';
import type { StudioProjectView } from '../model/project-view.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { PasteOutcome } from './session-clipboard.js';
import type { ImportRequest } from './useCanvasImport.js';

export const COPY_FAILED = 'Nothing was copied. Try a smaller selection.';
export const NOTHING_TO_PASTE = 'There is nothing to paste here.';
export const PASTE_FAILED = "This can't be pasted. Try copying it again.";
export const NOT_EDITABLE = "This canvas can't be edited right now.";

/** The retained session the clipboard settles against; read at call time, never captured. */
interface ClipboardSession {
  settle: () => Promise<void>;
  getCanEdit: () => boolean;
  isCurrent: () => boolean;
  getViewportSize: () => { width: number; height: number };
  pasteClipboard: (at?: { x: number; y: number }) => Promise<PasteOutcome>;
}
type Point = { x: number; y: number };

/**
 * Copy, Cut and Paste for one canvas. Copy and paste run in native; this owner settles completed
 * edits first, never touches the pasteboard when nothing is selected, deletes for Cut only after
 * the copy succeeded, and hands a pasteboard image to the one shared import owner.
 */
export function useCanvasClipboard(
  tab: CanvasWorkspaceTab,
  getView: () => StudioProjectView,
  getSession: () => ClipboardSession | null,
  importMedia: (request: ImportRequest) => Promise<void>,
) {
  const [notice, setNotice] = useState<string | null>(null);
  const copying = useRef(false);

  const copySelection = async (): Promise<void> => {
    const view = getView();
    const session = getSession();
    const ids = view.editor ? [...view.editor.state.selectedIds] : [];
    if (!session || ids.length === 0) return;
    if (copying.current) return;
    copying.current = true;
    setNotice(null);
    try {
      await session.settle();
      if (!session.isCurrent()) throw new Error('This canvas changed. Try again.');
      await studioClipboardCopy({ project_id: tab.projectId, client_id: view.clientId, node_ids: ids });
    } catch (error) {
      setNotice(COPY_FAILED);
      throw error;
    } finally {
      copying.current = false;
    }
  };

  const cutSelection = async (): Promise<void> => {
    const session = getSession();
    const ids = getView().editor ? [...getView().editor!.state.selectedIds] : [];
    if (!session || ids.length === 0) return;
    if (!session.getCanEdit()) { setNotice(NOT_EDITABLE); return; }
    await copySelection();
    const editor = getView().editor;
    const current = editor ? [...editor.state.selectedIds] : [];
    // Delete exactly what was copied: a changed selection or an unavailable canvas keeps its layers.
    if (!editor || !session.isCurrent() || !session.getCanEdit()
      || current.length !== ids.length || current.some((id, index) => id !== ids[index])) return;
    editor.deleteSelected();
  };

  const pasteAt = async (at?: Point): Promise<void> => {
    const session = getSession();
    if (!session) return;
    setNotice(null);
    if (!session.getCanEdit()) { setNotice(NOT_EDITABLE); return; }
    let outcome: PasteOutcome;
    try {
      outcome = await session.pasteClipboard(at);
    } catch (error) {
      setNotice(PASTE_FAILED);
      throw error;
    }
    if (outcome === 'none') setNotice(NOTHING_TO_PASTE);
    else if (outcome === 'refused') setNotice(PASTE_FAILED);
    else if (outcome === 'image') {
      const editor = getView().editor;
      const size = session.getViewportSize();
      const { panX = 0, panY = 0, zoom = 1 } = editor?.state ?? {};
      await importMedia({ source: 'clipboard', at: at ?? { x: (size.width / 2 - panX) / zoom, y: (size.height / 2 - panY) / zoom } });
    }
  };

  return { copySelection, cutSelection, pasteAt, clipboardNotice: notice };
}
