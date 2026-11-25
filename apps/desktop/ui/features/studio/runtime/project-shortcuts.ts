import type { Editor } from '@exec-studio/core/editor';
import { showErrorToast } from '../../../components/toast.js';
import { isEditorSurface } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';

/**
 * The shortcuts every Studio surface of a project shares: Save for an unsaved project, and Undo and Redo.
 * The caller has already decided that the surface is focused and the key is not going to a text field.
 */
export function dispatchProjectShortcut(event: KeyboardEvent, ctx: {
  editor: Editor;
  tab: Pick<CanvasWorkspaceTab, 'id' | 'draft' | 'readOnly' | 'surface'>;
  canEdit: boolean;
  publishNamed: ((tabId: string) => Promise<unknown>) | undefined;
}): boolean {
  const command = event.metaKey || event.ctrlKey;
  if (!command || event.altKey) return false;
  const key = event.key.toLowerCase();
  if (key === 's' && !event.shiftKey && ctx.tab.draft && !ctx.tab.readOnly) {
    event.preventDefault();
    const editor = isEditorSurface(ctx.tab);
    const message = editor ? 'This video could not be saved. Try again.' : 'This canvas could not be saved. Try again.';
    const toastId = editor ? 'editor:save' : 'canvas:save';
    void ctx.publishNamed?.(ctx.tab.id)
      .then((outcome) => {
        if (outcome === 'failed') showErrorToast(message, toastId);
      })
      .catch(() => {
        showErrorToast(message, toastId);
      });
    return true;
  }
  if (key === 'z' && ctx.canEdit) {
    event.preventDefault();
    if (event.shiftKey) ctx.editor.undo.redo(); else ctx.editor.undo.undo();
    return true;
  }
  return false;
}
