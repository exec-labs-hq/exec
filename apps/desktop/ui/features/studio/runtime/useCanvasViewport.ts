import { useCallback, useEffect, useRef } from "react";
import type { Editor } from "@exec-studio/core/editor";
import {
  studioSelectionReport,
  studioViewportReport,
} from "../../../platform/tauri/studio/sync.js";
import {
  boundedSelection,
  REPORT_INTERVAL_MS,
  sameIds,
  sameReport,
  viewportRect,
  type ViewportRect,
  type ViewportReport,
} from "../model/viewport-report.js";
import { viewportObstacles } from "../model/viewport-obstacles.js";

interface Options {
  projectId: string;
  clientId: string;
  editor: Editor | null;
  getViewportSize: () => { width: number; height: number };
  obstacles?: readonly ViewportRect[];
  isCurrent: () => boolean;
  onError: (error: unknown) => void;
}

/**
 * Advisory placement reports from existing editor events: at most one finite
 * call in flight, one latest queued report, 250 ms apart. A failed report is
 * forgotten (not retried) so the next real change sends again.
 *
 * The returned callback is stable. It marks the same pending viewport report
 * through one exact effect-owned ref (also while a report is in flight, which
 * then sends the latest measured size); the report rereads the size getter.
 */
export function useCanvasViewport(
  options: Options,
): (width: number, height: number) => void {
  const latest = useRef(options);
  latest.current = options;
  const markRef = useRef<(() => void) | null>(null);
  const markResize = useCallback(
    (_width: number, _height: number) => markRef.current?.(),
    [],
  );
  const { editor, projectId, clientId } = options;

  useEffect(() => {
    if (!editor) return;
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSent = 0;
    let viewDirty = true;
    let selectionDirty = true;
    let sentView: ViewportReport | null = null;
    let sentIds: string[] | null = null;
    const current = () => !stopped && latest.current.isCurrent();

    const flush = async () => {
      timer = null;
      if (!current() || inFlight) return;
      inFlight = true;
      lastSent = Date.now();
      try {
        if (viewDirty) {
          viewDirty = false;
          const size = latest.current.getViewportSize();
          const toDocument = (x: number, y: number) => editor.screenToCanvas(x, y);
          const rect = viewportRect(toDocument, size);
          const obstacles = rect && viewportObstacles(toDocument, size, latest.current.obstacles);
          const next = rect && obstacles && { pageId: editor.state.currentPageId, rect, obstacles };
          if (next && !sameReport(sentView, next)) {
            sentView = next;
            await studioViewportReport({
              project_id: projectId,
              client_id: clientId,
              page_id: next.pageId,
              rect: next.rect,
              obstacles: next.obstacles,
            });
          }
        }
        if (selectionDirty && current()) {
          selectionDirty = false;
          const ids = boundedSelection(editor.state.selectedIds);
          if (!sameIds(sentIds, ids)) {
            sentIds = ids;
            await studioSelectionReport({
              project_id: projectId,
              client_id: clientId,
              node_ids: ids,
            });
          }
        }
      } catch (error) {
        sentView = null;
        sentIds = null;
        if (current()) latest.current.onError(error);
      } finally {
        inFlight = false;
        if (viewDirty || selectionDirty) schedule();
      }
    };
    const schedule = () => {
      if (stopped || inFlight || timer !== null) return;
      timer = setTimeout(
        () => void flush(),
        Math.max(0, lastSent + REPORT_INTERVAL_MS - Date.now()),
      );
    };
    const markView = () => {
      viewDirty = true;
      schedule();
    };
    markRef.current = markView;
    const markSelection = () => {
      selectionDirty = true;
      schedule();
    };
    const stops = [
      editor.onEditorEvent("viewport:changed", markView),
      editor.onEditorEvent("page:changed", () => {
        viewDirty = true;
        markSelection();
      }),
      editor.onEditorEvent("selection:changed", markSelection),
    ];
    schedule();
    return () => {
      stopped = true;
      if (markRef.current === markView) markRef.current = null;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      for (const stop of stops) stop();
    };
  }, [editor, projectId, clientId]);
  useEffect(() => { markRef.current?.(); }, [options.obstacles]);
  return markResize;
}
