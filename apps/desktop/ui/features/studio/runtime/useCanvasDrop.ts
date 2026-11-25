import { useEffect, useRef, type RefObject } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import { hitTestCanvasDropPane, registerCanvasDropPane } from '../../../platform/tauri/drop-zones.js';
import { on } from '../../../platform/tauri/events.js';
import type { ImportRequest } from './useCanvasImport.js';

interface Options {
  pane: RefObject<HTMLElement | null>;
  getEditor: () => Editor | null;
  canEdit?: () => boolean;
  importMedia: (request: ImportRequest) => Promise<unknown>;
  onDragOverChange?: (over: boolean) => void;
}

/** Finder drops (`studio://drop`) on the canvas pane: each file is imported where it was dropped. */
export function useCanvasDrop(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const watchDrag = Boolean(options.onDragOverChange);

  useEffect(() => {
    const element = options.pane.current;
    if (!element) return;
    return registerCanvasDropPane(element);
  }, [options.pane]);

  useEffect(() => {
    let live = true;
    let stopDrop: (() => void) | undefined;
    let stopDrag: (() => void) | undefined;

    void on('studio://drop', (event) => {
      const { pane, getEditor, canEdit, importMedia, onDragOverChange } = latest.current;
      onDragOverChange?.(false);
      if (canEdit && !canEdit()) return;
      const editor = getEditor();
      const box = hitTestCanvasDropPane(pane.current, event.x, event.y);
      if (!live || !box || !editor) return;
      const at = editor.screenToCanvas(event.x - box.left, event.y - box.top);
      importMedia({ source: 'drop', dropToken: event.dropToken, at: { x: at.x, y: at.y } }).catch(() => undefined);
    }).then((unlisten) => (live ? (stopDrop = unlisten) : unlisten()), () => {});

    const ownerWin = options.pane.current?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    const clearDrag = () => latest.current.onDragOverChange?.(false);
    if (watchDrag) {
      void on('studio://drag', (event) => {
        if (!live) return;
        const { pane, getEditor, canEdit, onDragOverChange } = latest.current;
        if (event.kind === 'leave' || !getEditor() || (canEdit && !canEdit())) {
          clearDrag();
          return;
        }
        onDragOverChange?.(hitTestCanvasDropPane(pane.current, event.x, event.y) !== null);
      }).then((unlisten) => (live ? (stopDrag = unlisten) : unlisten()), () => {});
      ownerWin?.addEventListener('blur', clearDrag);
    }

    return () => {
      live = false;
      if (watchDrag) {
        ownerWin?.removeEventListener('blur', clearDrag);
        clearDrag();
      }
      stopDrop?.();
      stopDrag?.();
    };
  }, [options.pane, watchDrag]);
}
