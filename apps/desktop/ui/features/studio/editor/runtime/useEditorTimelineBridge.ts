import { useCallback, useContext, useMemo, useRef, useState, type RefObject } from 'react';
import { showErrorToast } from '../../../../components/toast.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { studioTimelineEdit } from '../../../../platform/tauri/studio/timeline.js';
import { snapshotMediaRecord } from '../../model/media-policy.js';
import type { StudioProjectView } from '../../model/project-view.js';
import { StudioAccountContext } from '../../runtime/account-context.js';
import type { CanvasImportCallbacks, ImportedMediaBatch, ImportRequest } from '../../runtime/useCanvasImport.js';
import {
  buildAddNodesToTimelineOps,
  type TimelineAssetItem,
} from '../../timeline/model/add-to-timeline.js';
import { planTimelineDropInsert } from '../../timeline/model/drop-insert.js';
import { HEADER_COLUMN_WIDTH } from '../../timeline/model/layout.js';
import { selectTimelineSnapshot } from '../../timeline/model/timeline-selectors.js';
import { recallTimelineState } from '../../timeline/model/timeline-state.js';
import { computeVisibleFrameRange } from '../../timeline/model/visible-range.js';
import { DEFAULT_PX_PER_FRAME } from '../../timeline/model/zoom.js';
import type { ExternalTimelineHover } from '../../timeline/runtime/useTimelineDropTarget.js';

export interface UseEditorTimelineBridgeOptions {
  readonly tab: CanvasWorkspaceTab;
  readonly view: StudioProjectView;
  readonly pane: RefObject<HTMLElement | null>;
  readonly editable: () => boolean;
  readonly startImport: (request: ImportRequest) => Promise<unknown>;
}

/**
 * Joins media import to the timeline: a file dropped on the timeline, or picked from a track's add button,
 * is imported into the project and then placed as clips where the person aimed it.
 */
export function useEditorTimelineBridge(options: UseEditorTimelineBridgeOptions) {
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
    const { tab, view } = latest.current;
    if (ops.length === 0) return;
    void studioTimelineEdit({ project_id: tab.projectId, client_id: view.clientId, ops }).catch(() => {
      showErrorToast("Couldn't add media to the timeline. Try again.", 'timeline:drop-place');
    });
  }, []);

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
      const project = view.project;
      if (!project) return;
      // The file result can arrive before the separate replica update.
      const assets = batch.assets ?? batch.hashes.flatMap((hash) => {
        const record = snapshotMediaRecord(hash, project.media.get(hash));
        return record ? [{ ...record, hash }] : [];
      });
      const items: TimelineAssetItem[] = assets.map(({ hash, ext, kind, durationMs }) => ({
        hash,
        ext,
        mediaKind: kind,
        ...(durationMs !== undefined ? { durationMs } : {}),
        name: kind[0]!.toUpperCase() + kind.slice(1),
      }));
      if (dropPoint) {
        dispatchTimelineOps(planOpsAtPoint(items, dropPoint.clientX, dropPoint.clientY));
      } else if (dialogTarget) {
        const timeline = selectTimelineSnapshot(project, null);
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

  return { externalHover, popoutContext, importCallbacks, onTimelineFileDrag, onTimelineFileDrop, importForTimeline };
}
