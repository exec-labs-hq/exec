import { useEffect, useRef, type RefObject } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import { hitTestCanvasDropPane, registerCanvasDropPane } from '../../../platform/tauri/drop-zones.js';
import { on } from '../../../platform/tauri/events.js';
import type { ImportRequest } from './useCanvasImport.js';

interface Options {
  pane: RefObject<HTMLElement | null>;
  getEditor: () => Editor | null;
  canEdit?: () => boolean;
  importMedia: (request: ImportRequest) => Promise<void>;
  onDragOverChange?: (over: boolean) => void;
}

/**
 * Finder drops arrive as native capabilities (`studio://drop`, CSS client pixels; paths stay native).
 * Only the pane that contains the point imports, converted to scene coordinates; any other canvas
 * ignores the event and the unused capability expires natively.
 */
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
      // A refusal is shown by the import owner's toast; there is nothing more to do here.
      importMedia({ source: 'drop', dropToken: event.dropToken, at: { x: at.x, y: at.y } }).catch(() => undefined);
    }).then(
      (unlisten) => {
        if (live) stopDrop = unlisten;
        else unlisten();
      },
      () => {
        /* no drop support without the event; menu import still works */
      },
    );

    const clearDrag = () => latest.current.onDragOverChange?.(false);
    if (watchDrag) {
      void on('studio://drag', (event) => {
        if (!live) return;
        const { pane, getEditor, canEdit, onDragOverChange } = latest.current;
        if (event.kind === 'leave' || !getEditor() || (canEdit && !canEdit())) {
          onDragOverChange?.(false);
          return;
        }
        onDragOverChange?.(hitTestCanvasDropPane(pane.current, event.x, event.y) !== null);
      }).then(
        (unlisten) => {
          if (live) stopDrag = unlisten;
          else unlisten();
        },
        () => {
          /* optional drag highlight */
        },
      );
      window.addEventListener('blur', clearDrag);
    }

    return () => {
      live = false;
      if (watchDrag) {
        window.removeEventListener('blur', clearDrag);
        clearDrag();
      }
      stopDrop?.();
      stopDrag?.();
    };
  }, [watchDrag]);
}
