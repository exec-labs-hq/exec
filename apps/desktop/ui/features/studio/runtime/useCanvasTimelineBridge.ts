import { useCallback, useContext, useMemo, useRef, useState, type RefObject } from 'react';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { studioTimelineEdit } from '../../../platform/tauri/studio/timeline.js';
import { snapshotMediaRecord } from '../model/media-policy.js';
import type { StudioProjectView } from '../model/project-view.js';
import {
  buildAddNodesToTimelineOps,
  buildAddSelectionToTimelineOps,
  extractEditorNodeAsset,
  type TimelineAssetItem,
} from '../timeline/model/add-to-timeline.js';
import { planTimelineDropInsert } from '../timeline/model/drop-insert.js';
import { HEADER_COLUMN_WIDTH } from '../timeline/model/layout.js';
import { selectTimelineSnapshot } from '../timeline/model/timeline-selectors.js';
import { recallTimelineState } from '../timeline/model/timeline-state.js';
import { computeVisibleFrameRange } from '../timeline/model/visible-range.js';
import { DEFAULT_PX_PER_FRAME } from '../timeline/model/zoom.js';
import type { TimelineDockState } from '../timeline/runtime/useTimelineDockState.js';
import type { ExternalTimelineHover } from '../timeline/runtime/useTimelineDropTarget.js';
import { StudioAccountContext } from './account-context.js';
import type { CanvasNodeTimelineDrag } from './useCanvasDrop.js';
import type { CanvasImportCallbacks, ImportedMediaBatch, ImportRequest } from './useCanvasImport.js';

export interface UseCanvasTimelineBridgeOptions {
  readonly tab: CanvasWorkspaceTab;
  readonly view: StudioProjectView;
  readonly pane: RefObject<HTMLElement | null>;
  readonly editable: () => boolean;
  readonly timelineDock: TimelineDockState;
  readonly startImport: (request: ImportRequest) => Promise<unknown>;
}

export function useCanvasTimelineBridge(options: UseCanvasTimelineBridgeOptions) {
  const accountKey = useContext(StudioAccountContext);
  const latest = useRef(options);
  latest.current = options;
  const [externalHover, setExternalHover] = useState<ExternalTimelineHover | null>(null);
  const pendingFileDropRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const pendingDialogTargetRef = useRef<{ trackId?: string | undefined; startFrame?: number | undefined } | null>(null);

  const planOpsAtPoint = useCallback((items: readonly TimelineAssetItem[], clientX: number, clientY: number) => {
    const { tab, view, pane } = latest.current;
    const project = view.project;
    if (!project || items.length === 0) return [];
    const timeline = selectTimelineSnapshot(project, null);
    const scroller = pane.current?.querySelector<HTMLElement>('[data-timeline-drop-zone="true"]');
    if (!scroller) return buildAddNodesToTimelineOps(items, timeline);
    const saved = recallTimelineState(tab.projectId);
    const pxPerFrame = saved?.pxPerFrame ?? DEFAULT_PX_PER_FRAME;
    const rect = scroller.getBoundingClientRect();
    const plan = planTimelineDropInsert({
      timeline,
      items,
      trackAreaX: clientX - rect.left + scroller.scrollLeft - HEADER_COLUMN_WIDTH,
      trackAreaY: clientY - rect.top + scroller.scrollTop,
      pxPerFrame,
      trackHeights: saved?.trackHeights ?? {},
      snap: saved?.snap ?? true,
      playheadFrame: 0,
      visibleRange: computeVisibleFrameRange(scroller.scrollLeft, Math.max(320, rect.width - HEADER_COLUMN_WIDTH), pxPerFrame, timeline.settings.fps),
    });
    return plan?.ops ?? buildAddNodesToTimelineOps(items, timeline);
  }, []);

  const dispatchTimelineOps = useCallback((ops: ReturnType<typeof buildAddNodesToTimelineOps>) => {
    const { tab, view, timelineDock } = latest.current;
    if (ops.length === 0) return;
    timelineDock.setOpen(true);
    void studioTimelineEdit({ project_id: tab.projectId, client_id: view.clientId, ops }).catch(() => undefined);
  }, []);

  const addSelectionToTimeline = useCallback(() => {
    const { view, editable } = latest.current;
    if (!editable() || !view.editor || !view.project) return;
    const timeline = selectTimelineSnapshot(view.project, null);
    dispatchTimelineOps(buildAddSelectionToTimelineOps({ editor: view.editor, project: view.project, timeline }));
  }, [dispatchTimelineOps]);

  const toggleTimelineExpanded = useCallback(() => {
    if (!latest.current.editable()) return;
    latest.current.timelineDock.toggleExpanded();
  }, []);

  const onCanvasNodeTimelineDrag = useCallback((drag: CanvasNodeTimelineDrag | null) => {
    const { view } = latest.current;
    if (!drag || !view.editor) {
      setExternalHover(null);
      return;
    }
    const items = drag.nodeIds
      .map((id) => extractEditorNodeAsset(view.editor!, view.project ?? null, id))
      .filter((item): item is TimelineAssetItem => item !== null)
      .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
    setExternalHover(items.length > 0 ? { items, clientX: drag.clientX, clientY: drag.clientY } : null);
  }, []);

  const onCanvasNodeTimelineDrop = useCallback((nodeIds: readonly string[], clientX: number, clientY: number) => {
    setExternalHover(null);
    const { view, editable } = latest.current;
    if (!editable() || !view.editor || !view.project) return;
    const items = nodeIds
      .map((id) => extractEditorNodeAsset(view.editor!, view.project, id))
      .filter((item): item is TimelineAssetItem => item !== null)
      .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
    dispatchTimelineOps(planOpsAtPoint(items, clientX, clientY));
  }, [dispatchTimelineOps, planOpsAtPoint]);

  const onTimelineFileDrag = useCallback((hover: { clientX: number; clientY: number } | null) => {
    setExternalHover(
      hover ? { items: [{ hash: 'pending', ext: 'mp4', mediaKind: 'video', name: 'Import' }], clientX: hover.clientX, clientY: hover.clientY } : null,
    );
  }, []);

  const onTimelineFileDrop = useCallback((dropToken: string, clientX: number, clientY: number) => {
    setExternalHover(null);
    if (!latest.current.editable()) return;
    pendingFileDropRef.current = { clientX, clientY };
    void latest.current.startImport({ source: 'drop', dropToken, at: { x: 0, y: 0 } }).catch(() => {
      pendingFileDropRef.current = null;
    });
  }, []);

  const importCallbacks = useMemo<CanvasImportCallbacks>(() => ({
    onImported: (batch: ImportedMediaBatch) => {
      const dropPoint = pendingFileDropRef.current;
      const dialogTarget = pendingDialogTargetRef.current;
      pendingFileDropRef.current = null;
      pendingDialogTargetRef.current = null;
      if (!dropPoint && !dialogTarget) return;
      const { view } = latest.current;
      const items: TimelineAssetItem[] = [];
      const seenHashes = new Set<string>();
      if (view.editor) {
        for (const nodeId of batch.nodeIds) {
          const item = extractEditorNodeAsset(view.editor, view.project ?? null, nodeId);
          if (item) { seenHashes.add(item.hash); items.push(item); }
        }
      }
      for (const hash of batch.hashes) {
        if (seenHashes.has(hash)) continue;
        const rec = view.project ? snapshotMediaRecord(hash, view.project.media.get(hash)) : undefined;
        if (rec) items.push({ hash, ext: rec.ext, mediaKind: rec.kind, ...(rec.durationMs !== undefined ? { durationMs: rec.durationMs } : {}), name: rec.kind });
      }
      if (dropPoint) {
        dispatchTimelineOps(planOpsAtPoint(items, dropPoint.clientX, dropPoint.clientY));
      } else if (dialogTarget && view.project) {
        const timeline = selectTimelineSnapshot(view.project, null);
        dispatchTimelineOps(
          buildAddNodesToTimelineOps(items, timeline, {
            ...(dialogTarget.trackId ? { preferredTrackId: dialogTarget.trackId } : {}),
            ...(dialogTarget.startFrame !== undefined ? { startFrame: dialogTarget.startFrame } : {}),
          }),
        );
      }
    },
    onImportFailed: () => {
      pendingFileDropRef.current = null;
      pendingDialogTargetRef.current = null;
    },
  }), [dispatchTimelineOps, planOpsAtPoint]);

  const importForTimeline = useCallback((target?: { trackId?: string | undefined; startFrame?: number | undefined }) => {
    if (!latest.current.editable()) return;
    pendingDialogTargetRef.current = target ?? {};
    void latest.current.startImport({ source: 'dialog' }).catch(() => {
      pendingDialogTargetRef.current = null;
    });
  }, []);

  const revealNode = useCallback((nodeId: string) => {
    const { view, timelineDock } = latest.current;
    if (timelineDock.mode === 'expanded') timelineDock.setMode('dock');
    if (view.editor) {
      view.editor.select([nodeId]);
      view.editor.zoomToSelection?.();
    }
  }, []);

  const popoutContext = useMemo(
    () => (accountKey
      ? {
          accountKey,
          threadId: options.tab.threadId,
          slug: options.tab.slug,
          title: options.tab.title,
          ...(options.tab.draft !== undefined ? { draft: options.tab.draft } : {}),
        }
      : undefined),
    [accountKey, options.tab.draft, options.tab.slug, options.tab.threadId, options.tab.title],
  );

  return {
    externalHover, popoutContext, importCallbacks, addSelectionToTimeline, toggleTimelineExpanded,
    onCanvasNodeTimelineDrag, onCanvasNodeTimelineDrop, onTimelineFileDrag, onTimelineFileDrop, revealNode, importForTimeline,
  };
}
