import { memo, type PointerEvent as ReactPointerEvent } from 'react';
import type { Clip, Fps, Track } from 'exec-video/model';
import { trackRowHeight } from '../model/layout.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import type { ClipDragPreview } from '../runtime/useTimelineEdit.js';
import { ClipLayer, type ClipLayerProps } from './ClipLayer.js';
import { TrackHeader, type TrackAudioAction } from './TrackHeader.js';

export interface TrackRowProps {
  readonly projectId: string;
  readonly track: Track;
  readonly visibleClips: readonly Clip[];
  readonly allTrackClips: readonly Clip[];
  readonly fps: Fps;
  readonly pxPerFrame: number;
  readonly contentWidthPx: number;
  readonly topPx?: number;
  readonly customHeight?: number;
  readonly scrollX: number;
  readonly viewportWidthPx: number;
  readonly derivedRevision: number;
  readonly drawScheduler: CanvasDrawScheduler;
  readonly selection: ReadonlySet<string>;
  readonly trackSelected?: boolean;
  readonly dragPreview: ClipDragPreview | null;
  readonly rangeTool?: ClipLayerProps['rangeTool'];
  readonly draggedClip?: Clip | null | undefined;
  readonly onSelectClip: (clipId: string, additive: boolean) => void;
  readonly onSelectTrack?: (trackId: string) => void;
  readonly onMoveStart: (clip: Clip, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onTrimStart: (clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => void;
  readonly onAddTransition: (clipId: string) => void;
  readonly onToggleMute: (track: Track) => void;
  readonly onToggleLock: (track: Track) => void;
  readonly onToggleDuck?: ((track: Track) => void) | undefined;
  readonly onGainCommit: (trackId: string, gainDb: number) => void;
  readonly onTrackAudioAction?: ((track: Track, action: TrackAudioAction) => void) | undefined;
  readonly onRemoveTrack?: ((trackId: string) => void) | undefined;
  readonly onClipContextMenu?: ClipLayerProps['onClipContextMenu'];
}

export const TrackRow = memo(function TrackRow({
  projectId,
  track,
  visibleClips,
  allTrackClips,
  fps,
  pxPerFrame,
  contentWidthPx,
  topPx,
  customHeight,
  scrollX,
  viewportWidthPx,
  derivedRevision,
  drawScheduler,
  selection,
  trackSelected,
  dragPreview,
  rangeTool,
  draggedClip,
  onSelectClip,
  onSelectTrack,
  onMoveStart,
  onTrimStart,
  onAddTransition,
  onToggleMute,
  onToggleLock,
  onToggleDuck,
  onGainCommit,
  onTrackAudioAction,
  onRemoveTrack,
  onClipContextMenu,
}: TrackRowProps) {
  const rowHeight = trackRowHeight(track.kind, customHeight);
  const tintClass = trackSelected ? 'bg-primary/10' : track.order % 2 === 0 ? 'bg-canvas-floor' : 'bg-muted/40';

  return (
    <div
      data-track-id={track.id}
      data-track-kind={track.kind}
      role="row"
      aria-label={track.name}
      aria-selected={Boolean(trackSelected)}
      style={{
        height: `${rowHeight}px`,
        ...(topPx !== undefined ? { position: 'absolute', top: `${topPx}px`, left: 0, right: 0 } : {}),
      }}
      className={`flex min-w-full items-stretch ${tintClass}`}
    >
      <div role="rowheader" className="sticky left-0 z-40 border-b border-border bg-canvas-panel">
        <TrackHeader
          track={track}
          selected={trackSelected}
          onSelectTrack={onSelectTrack}
          hasClips={allTrackClips.length > 0}
          onRemoveTrack={onRemoveTrack}
          onToggleMute={onToggleMute}
          onToggleLock={onToggleLock}
          onToggleDuck={onToggleDuck}
          onGainCommit={onGainCommit}
          onTrackAudioAction={onTrackAudioAction}
        />
      </div>
      <ClipLayer
        projectId={projectId}
        trackId={track.id}
        trackKind={track.kind}
        locked={track.locked}
        dimmed={track.muted}
        visibleClips={visibleClips}
        allTrackClips={allTrackClips}
        fps={fps}
        pxPerFrame={pxPerFrame}
        contentWidthPx={contentWidthPx}
        rowHeightPx={rowHeight}
        scrollX={scrollX}
        viewportWidthPx={viewportWidthPx}
        derivedRevision={derivedRevision}
        drawScheduler={drawScheduler}
        selection={selection}
        dragPreview={dragPreview}
        rangeTool={rangeTool}
        draggedClip={draggedClip}
        onSelectClip={onSelectClip}
        onMoveStart={onMoveStart}
        onTrimStart={onTrimStart}
        onAddTransition={onAddTransition}
        onClipContextMenu={onClipContextMenu}
      />
    </div>
  );
});
