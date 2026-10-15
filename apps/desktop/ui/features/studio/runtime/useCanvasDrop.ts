import { useEffect, useRef, type RefObject } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import { on } from '../../../platform/tauri/events.js';
import type { ImportRequest } from './useCanvasImport.js';

interface Options {
  pane: RefObject<HTMLElement | null>;
  getEditor: () => Editor | null;
  importMedia: (request: ImportRequest) => Promise<void>;
}

/**
 * Finder drops arrive as native capabilities (`studio://drop`, CSS client pixels; paths stay native).
 * Only the pane that contains the point imports, converted to scene coordinates; any other canvas
 * ignores the event and the unused capability expires natively.
 */
export function useCanvasDrop(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void on('studio://drop', (event) => {
      const { pane, getEditor, importMedia } = latest.current;
      const box = pane.current?.getBoundingClientRect();
      const editor = getEditor();
      if (!live || !box || !editor || !box.width || !box.height) return;
      if (event.x < box.left || event.x > box.right || event.y < box.top || event.y > box.bottom) return;
      const at = editor.screenToCanvas(event.x - box.left, event.y - box.top);
      // A refusal is shown by the import owner's fixed copy; there is nothing more to do here.
      importMedia({ source: 'drop', dropToken: event.dropToken, at: { x: at.x, y: at.y } }).catch(() => undefined);
    }).then(
      (unlisten) => { if (live) stop = unlisten; else unlisten(); },
      () => { /* no drop support without the event; menu import still works */ },
    );
    return () => { live = false; stop?.(); };
  }, []);
}
