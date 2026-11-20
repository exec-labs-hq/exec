import type { PointerEvent as ReactPointerEvent } from 'react';
import type { Clip, Fps, TrackKind } from 'exec-video/model';
import { TRANSITION_HANDLE_SIZE } from '../model/layout.js';
import { frameToPx } from '../model/zoom.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import type { ClipDragPreview } from '../runtime/useTimelineEdit.js';
import { ClipView, defaultClipLabel } from './ClipView.js';

export interface ClipLayerProps {
  readonly projectId: string;
  readonly trackId: string;
  readonly trackKind: TrackKind;
  readonly locked: boolean;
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
  readonly onSelectClip: (clipId: string, additive: boolean) => void;
  readonly onMoveStart: (clip: Clip, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onTrimStart: (clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => void;
  readonly onAddTransition: (clipId: string) => void;
  readonly onClipContextMenu?: ((clip: Clip, x: number, y: number) => void) | undefined;
}

export function ClipLayer({
  projectId,
  trackKind,
  locked,
  visibleClips,
  allTrackClips,
  fps,
  pxPerFrame,
  contentWidthPx,
  rowHeightPx,
  scrollX,
  viewportWidthPx,
  derivedRevision,
  drawScheduler,
  selection,
  dragPreview,
  onSelectClip,
  onMoveStart,
  onTrimStart,
  onAddTransition,
  onClipContextMenu,
}: ClipLayerProps) {
  const supportsTransitions = !locked && (trackKind === 'video' || trackKind === 'overlay');
  const visibleIds = new Set(visibleClips.map((c) => c.id));

  return (
    <div style={{ width: `${contentWidthPx}px` }} className="relative h-full shrink-0">
      {visibleClips.map((clip) => {
        const previewing = dragPreview?.clipId === clip.id;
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
          const seamX = frameToPx(clip.start, pxPerFrame) - Math.round(TRANSITION_HANDLE_SIZE / 2);
          return (
            <button
              key={`tr-${clip.id}`}
              type="button"
              data-transition-clip-id={clip.id}
              aria-label={`Add transition to ${defaultClipLabel(clip)}`}
              onClick={(ev) => {
                ev.stopPropagation();
                onAddTransition(clip.id);
              }}
              style={{
                left: `${seamX}px`,
                width: `${TRANSITION_HANDLE_SIZE}px`,
                height: `${TRANSITION_HANDLE_SIZE}px`,
              }}
              className="absolute top-1/2 z-20 -translate-y-1/2 flex items-center justify-center rounded-compact-control border border-border-strong bg-floating-panel text-muted-foreground opacity-75 transition-opacity duration-(--duration-fast) hover:border-primary hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
            >
              <span aria-hidden={true} className="h-1.5 w-1.5 rotate-45 bg-primary" />
            </button>
          );
        })}
    </div>
  );
}
