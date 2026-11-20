import { useEffect, useRef, type RefObject } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import { hitTestCanvasDropPane, registerCanvasDropPane } from '../../../platform/tauri/drop-zones.js';
import { on } from '../../../platform/tauri/events.js';
import type { ImportRequest } from './useCanvasImport.js';

export interface CanvasNodeTimelineDrag {
  readonly nodeIds: readonly string[];
  readonly clientX: number;
  readonly clientY: number;
}

interface Options {
  pane: RefObject<HTMLElement | null>;
  getEditor: () => Editor | null;
  canEdit?: () => boolean;
  importMedia: (request: ImportRequest) => Promise<unknown>;
  onDragOverChange?: (over: boolean) => void;
  onTimelineFileDrop?: (dropToken: string, clientX: number, clientY: number) => void;
  onTimelineFileDrag?: (hover: { clientX: number; clientY: number } | null) => void;
  onCanvasNodeTimelineDrag?: (drag: CanvasNodeTimelineDrag | null) => void;
  onCanvasNodeTimelineDrop?: (nodeIds: readonly string[], clientX: number, clientY: number) => void;
}

function hitTimelineDropZone(pane: HTMLElement | null, x: number, y: number): boolean {
  const zone = pane?.querySelector<HTMLElement>('[data-timeline-drop-zone="true"]');
  if (!zone) return false;
  const rect = zone.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function nodeHasTimelineMedia(editor: Editor, nodeId: string): boolean {
  const node = editor.graph?.getNode?.(nodeId);
  if (!node) return false;
  return Boolean(node.media || node.fills?.some((f) => f.type === 'IMAGE' && Boolean(f.imageHash)));
}

/**
 * Finder drops (`studio://drop`) and canvas-node-to-timeline pointer drag seam.
 * Routes external file drops over `[data-timeline-drop-zone="true"]` to `onTimelineFileDrop`,
 * and exposes pointer drag coordinates when dragging selected media/image nodes onto the timeline.
 */
export function useCanvasDrop(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const watchDrag = Boolean(options.onDragOverChange || options.onTimelineFileDrag);
  const watchNodeSeam = Boolean(options.onCanvasNodeTimelineDrop || options.onCanvasNodeTimelineDrag);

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
      const { pane, getEditor, canEdit, importMedia, onDragOverChange, onTimelineFileDrag, onTimelineFileDrop } = latest.current;
      onDragOverChange?.(false);
      onTimelineFileDrag?.(null);
      if (canEdit && !canEdit()) return;
      const editor = getEditor();
      const box = hitTestCanvasDropPane(pane.current, event.x, event.y);
      if (!live || !box || !editor) return;
      if (onTimelineFileDrop && hitTimelineDropZone(pane.current, event.x, event.y)) {
        onTimelineFileDrop(event.dropToken, event.x, event.y);
        return;
      }
      const at = editor.screenToCanvas(event.x - box.left, event.y - box.top);
      importMedia({ source: 'drop', dropToken: event.dropToken, at: { x: at.x, y: at.y } }).catch(() => undefined);
    }).then((unlisten) => (live ? (stopDrop = unlisten) : unlisten()), () => {});

    const ownerWin = options.pane.current?.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    const clearDrag = () => {
      latest.current.onDragOverChange?.(false);
      latest.current.onTimelineFileDrag?.(null);
    };
    if (watchDrag) {
      void on('studio://drag', (event) => {
        if (!live) return;
        const { pane, getEditor, canEdit, onDragOverChange, onTimelineFileDrag } = latest.current;
        if (event.kind === 'leave' || !getEditor() || (canEdit && !canEdit())) {
          clearDrag();
          return;
        }
        const inPane = hitTestCanvasDropPane(pane.current, event.x, event.y) !== null;
        const inTimeline = inPane && hitTimelineDropZone(pane.current, event.x, event.y);
        onDragOverChange?.(inPane && !inTimeline);
        onTimelineFileDrag?.(inTimeline ? { clientX: event.x, clientY: event.y } : null);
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

  useEffect(() => {
    const paneEl = options.pane.current;
    const ownerDoc = paneEl?.ownerDocument;
    if (!watchNodeSeam || !paneEl || !ownerDoc) return;

    let activeIds: string[] | null = null;
    let startX = 0;
    let startY = 0;
    let dragging = false;

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement | null;
      if (!target || target.tagName !== 'CANVAS' || !paneEl.contains(target)) return;
      const { getEditor, canEdit } = latest.current;
      if (canEdit && !canEdit()) return;
      const editor = getEditor();
      if (!editor?.state?.selectedIds?.size) return;
      const mediaIds = [...editor.state.selectedIds].filter((id) => nodeHasTimelineMedia(editor, id));
      if (mediaIds.length === 0) return;
      activeIds = mediaIds;
      startX = ev.clientX;
      startY = ev.clientY;
      dragging = false;
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!activeIds) return;
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      dragging = true;
      const overZone = hitTimelineDropZone(paneEl, ev.clientX, ev.clientY);
      latest.current.onCanvasNodeTimelineDrag?.(
        overZone ? { nodeIds: activeIds, clientX: ev.clientX, clientY: ev.clientY } : null,
      );
    };

    const finish = (ev: PointerEvent | null, commit: boolean) => {
      if (!activeIds) return;
      const ids = activeIds;
      const wasDragging = dragging;
      activeIds = null;
      dragging = false;
      latest.current.onCanvasNodeTimelineDrag?.(null);
      if (commit && wasDragging && ev && hitTimelineDropZone(paneEl, ev.clientX, ev.clientY)) {
        ownerDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        latest.current.onCanvasNodeTimelineDrop?.(ids, ev.clientX, ev.clientY);
      }
    };

    const onPointerUp = (ev: PointerEvent) => finish(ev, true);
    const onPointerCancel = () => finish(null, false);

    ownerDoc.addEventListener('pointerdown', onPointerDown);
    ownerDoc.addEventListener('pointermove', onPointerMove);
    ownerDoc.addEventListener('pointerup', onPointerUp, true);
    ownerDoc.addEventListener('pointercancel', onPointerCancel);
    return () => {
      ownerDoc.removeEventListener('pointerdown', onPointerDown);
      ownerDoc.removeEventListener('pointermove', onPointerMove);
      ownerDoc.removeEventListener('pointerup', onPointerUp, true);
      ownerDoc.removeEventListener('pointercancel', onPointerCancel);
      latest.current.onCanvasNodeTimelineDrag?.(null);
    };
  }, [options.pane, watchNodeSeam]);
}
