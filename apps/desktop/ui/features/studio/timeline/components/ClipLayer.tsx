import type { PointerEvent as ReactPointerEvent } from 'react';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { Clip, Fps, TrackKind } from 'exec-video/model';
import { TRANSITION_HANDLE_SIZE } from '../model/layout.js';
import { frameToPx } from '../model/zoom.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import type { ClipDragPreview } from '../runtime/useTimelineEdit.js';
import { ClipView, defaultClipLabel, type ClipViewProps } from './ClipView.js';

export interface ClipLayerProps {
  readonly projectId: string;
  readonly trackId: string;
  readonly trackKind: TrackKind;
  readonly locked: boolean;
  /** A muted track's clips fade back so the cut shows what will be heard. */
  readonly dimmed?: boolean | undefined;
  readonly visibleClips: readonly Clip[];
  readonly allTrackClips: readonly Clip[];
  readonly fps: Fps;
  readonly pxPerFrame: number;
  readonly contentWidthPx: number;
  readonly rowHeightPx: number;
  readonly scrollX: number;
  readonly viewportWidthPx: number;
  readonly derivedRevision: number;
  readonly drawScheduler: CanvasDrawScheduler;
  readonly selection: ReadonlySet<string>;
  readonly dragPreview: ClipDragPreview | null;
  readonly rangeTool?: ClipViewProps['rangeTool'];
  readonly draggedClip?: Clip | null | undefined;
  readonly onSelectClip: (clipId: string, additive: boolean) => void;
  readonly onMoveStart: (clip: Clip, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onTrimStart: (clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => void;
  readonly onAddTransition: (clipId: string) => void;
  readonly onClipContextMenu?: ClipViewProps['onContextMenu'];
}

export function ClipLayer({
  projectId, trackId, trackKind, locked, dimmed = false, visibleClips, allTrackClips, fps, pxPerFrame,
  contentWidthPx, rowHeightPx, scrollX, viewportWidthPx, derivedRevision, drawScheduler, selection,
  dragPreview, draggedClip = null, rangeTool, onSelectClip, onMoveStart, onTrimStart, onAddTransition, onClipContextMenu,
}: ClipLayerProps) {
  const supportsTransitions = !locked && (trackKind === 'video' || trackKind === 'overlay');
  const visibleIds = new Set(visibleClips.map((c) => c.id));
  const movingAwayId = dragPreview && !dragPreview.altCopy && dragPreview.trackId !== trackId ? dragPreview.clipId : null;
  const incomingClip =
    dragPreview && !dragPreview.altCopy && dragPreview.trackId === trackId && draggedClip && !visibleIds.has(draggedClip.id)
      ? draggedClip
      : null;
  const renderedClips = incomingClip
    ? [...visibleClips.filter((c) => c.id !== movingAwayId), incomingClip]
    : movingAwayId ? visibleClips.filter((c) => c.id !== movingAwayId) : visibleClips;
  const minSeamClipWidthPx = TRANSITION_HANDLE_SIZE * 2;

  return (
    <div role="gridcell" style={{ width: `${contentWidthPx}px` }} className={`relative isolate h-full shrink-0 border-b border-border transition-opacity duration-(--duration-fast) ${dimmed ? 'opacity-50' : ''}`}>
      {renderedClips.map((clip) => {
        const previewing = dragPreview?.clipId === clip.id && (dragPreview.altCopy || dragPreview.trackId === trackId);
        const displayStart = previewing ? dragPreview.start : clip.start;
        const displayDur = previewing ? dragPreview.dur : clip.dur;
        return (
          <ClipView
            key={clip.id}
            projectId={projectId}
            clip={clip}
            displayStart={displayStart}
            displayDur={displayDur}
            fps={fps}
            pxPerFrame={pxPerFrame}
            rowHeightPx={rowHeightPx}
            scrollX={scrollX}
            viewportWidthPx={viewportWidthPx}
            derivedRevision={derivedRevision}
            drawScheduler={drawScheduler}
            selected={selection.has(clip.id)}
            locked={locked}
            rangeTool={rangeTool}
            onSelect={onSelectClip}
            onMoveStart={onMoveStart}
            onTrimStart={onTrimStart}
            onContextMenu={onClipContextMenu}
          />
        );
      })}
      {supportsTransitions &&
        allTrackClips.map((clip, idx) => {
          if (idx === 0 || clip.type !== 'media' || !visibleIds.has(clip.id)) return null;
          const prev = allTrackClips[idx - 1];
          if (!prev || prev.type !== 'media') return null;
          const gapFrames = Math.abs(clip.start - (prev.start + prev.dur));
          const hasTransition = Boolean(clip.transition);
          if (gapFrames > Math.ceil(fps / 2) && !hasTransition) return null;
          if (frameToPx(prev.dur, pxPerFrame) < minSeamClipWidthPx || frameToPx(clip.dur, pxPerFrame) < minSeamClipWidthPx) return null;
          const seamX = frameToPx(clip.start, pxPerFrame) - 12;
          const seamLabel = `Add transition to ${defaultClipLabel(clip)}`;
          return (
            <Tooltip key={`tr-${clip.id}`} content={seamLabel} hasHoverIndication={false}>
              <button
                type="button"
                data-transition-clip-id={clip.id}
                aria-label={seamLabel}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onAddTransition(clip.id);
                }}
                style={{ left: `${seamX}px` }}
                className="group/seam absolute top-1/2 z-20 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-compact-control interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  aria-hidden={true}
                  style={{ width: `${TRANSITION_HANDLE_SIZE}px`, height: `${TRANSITION_HANDLE_SIZE}px` }}
                  className="flex items-center justify-center rounded-compact-control border border-border-strong bg-floating-panel opacity-75 transition-opacity duration-(--duration-fast) group-hover/seam:border-primary group-hover/seam:opacity-100 group-focus-visible/seam:border-primary group-focus-visible/seam:opacity-100"
                >
                  <span className="size-1.5 rotate-45 bg-primary" />
                </span>
              </button>
            </Tooltip>
          );
        })}
    </div>
  );
}
