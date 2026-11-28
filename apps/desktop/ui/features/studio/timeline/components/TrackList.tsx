import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { MAX_TRACKS, type Clip, type Fps, type Track } from 'exec-video/model';
import type { TimelineDropInsertionLineState } from '../model/drop-insert.js';
import { DEFAULT_VIEWPORT_HEIGHT_PX, DEFAULT_VIEWPORT_WIDTH_PX, HEADER_COLUMN_WIDTH } from '../model/layout.js';
import type { SnapGuideLine } from '../model/snap.js';
import { recallTimelineState } from '../model/timeline-state.js';
import { budgetVisibleClipsByTrack, computeVisibleTracks, type VisibleFrameRange } from '../model/visible-range.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import type { ClipDragPreview } from '../runtime/useTimelineEdit.js';
import { DropInsertionLine } from './DropInsertionLine.js';
import { EmptyTimelineActions } from './EmptyTimelineActions.js';
import { NewTrackLane } from './NewTrackLane.js';
import { Playhead } from './Playhead.js';
import { Ruler } from './Ruler.js';
import { SnapGuide } from './SnapGuide.js';
import type { TrackAudioAction } from './TrackHeader.js';
import type { TrackCreation } from './TrackPicker.js';
import { TrackRow, type TrackRowProps } from './TrackRow.js';

export interface TrackListProps {
  readonly projectId: string;
  readonly tracks: readonly Track[];
  readonly clipsByTrack: ReadonlyMap<string, readonly Clip[]>;
  readonly frame?: number;
  readonly fps: Fps;
  readonly durationF: number;
  readonly pxPerFrame: number;
  readonly contentWidthPx: number;
  readonly scrollX: number;
  readonly initialScrollY?: number;
  readonly trackHeights: Readonly<Record<string, number>>;
  readonly visibleRange: VisibleFrameRange;
  readonly derivedRevision: number;
  readonly drawScheduler: CanvasDrawScheduler;
  readonly selection: ReadonlySet<string>;
  readonly selectedTrackId?: string | null;
  readonly dragPreview: ClipDragPreview | null;
  readonly rangeTool?: TrackRowProps['rangeTool'];
  readonly snapGuide: SnapGuideLine | null;
  readonly insertionLine?: TimelineDropInsertionLineState | null;
  readonly playheadRef: RefObject<HTMLDivElement | null>;
  readonly onBindScroller?: (el: HTMLDivElement | null) => void;
  readonly onScrollChange: (scrollX: number, scrollY: number) => void;
  readonly onViewportMeasure: (widthPx: number, heightPx: number) => void;
  readonly onZoomStep: (factor: number) => void;
  readonly onSeek: (frame: number) => void;
  readonly onScrubChange: (scrubbing: boolean) => void;
  readonly onSelectClip: (clipId: string, additive: boolean) => void;
  readonly onSelectTrack?: (trackId: string) => void;
  readonly onClearSelection: () => void;
  readonly onMoveStart: (clip: Clip, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onTrimStart: (clip: Clip, edge: 'start' | 'end', event: ReactPointerEvent<HTMLElement>) => void;
  readonly onAddTransition: (clipId: string) => void;
  readonly onToggleMute: (track: Track) => void;
  readonly onToggleLock: (track: Track) => void;
  readonly onToggleDuck?: ((track: Track) => void) | undefined;
  readonly onGainCommit: (trackId: string, gainDb: number) => void;
  readonly onTrackAudioAction?: ((track: Track, action: TrackAudioAction) => void) | undefined;
  readonly onRemoveTrack?: ((trackId: string) => void) | undefined;
  readonly onClipContextMenu?: TrackRowProps['onClipContextMenu'];
  readonly onAddEmptyMedia?: (() => void) | undefined;
  readonly trackCreation?: TrackCreation | undefined;
  readonly onGenerateEmptyAudio?: ((kind: 'music' | 'voice') => void) | undefined;
  readonly onDragOver?: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onDragLeave?: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onDrop?: (event: ReactDragEvent<HTMLDivElement>) => void;
}
export function TrackList({
  projectId, tracks, clipsByTrack, frame = 0, fps, durationF, pxPerFrame, contentWidthPx, scrollX, initialScrollY = 0,
  trackHeights, visibleRange, derivedRevision, drawScheduler, selection, selectedTrackId,
  dragPreview, rangeTool, snapGuide, insertionLine = null, playheadRef, onBindScroller,
  onScrollChange, onViewportMeasure, onZoomStep, onSeek, onScrubChange,
  onSelectClip, onSelectTrack, onClearSelection, onMoveStart, onTrimStart,
  onAddTransition, onToggleMute, onToggleLock, onToggleDuck, onGainCommit,
  onTrackAudioAction, onRemoveTrack, onClipContextMenu, onAddEmptyMedia, trackCreation, onGenerateEmptyAudio,
  onDragOver, onDragLeave, onDrop,
}: TrackListProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [scrollY, setScrollY] = useState(initialScrollY);
  const [viewport, setViewport] = useState({ width: DEFAULT_VIEWPORT_WIDTH_PX, height: DEFAULT_VIEWPORT_HEIGHT_PX });
  const initialPosRef = useRef({ projectId, scrollX, scrollY: initialScrollY });
  if (initialPosRef.current.projectId !== projectId) initialPosRef.current = { projectId, scrollX, scrollY: initialScrollY };

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const saved = recallTimelineState(projectId);
    el.scrollLeft = saved?.scrollX ?? initialPosRef.current.scrollX;
    el.scrollTop = saved?.scrollY ?? initialPosRef.current.scrollY;
    setScrollY(saved?.scrollY ?? initialPosRef.current.scrollY);
  }, [projectId]);
  const onZoomStepRef = useRef(onZoomStep);
  onZoomStepRef.current = onZoomStep;
  useEffect(() => {
    const el = scrollerRef.current;
    onBindScroller?.(el);
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        onZoomStepRef.current(event.deltaY < 0 ? 1.15 : 0.87);
      } else if (event.shiftKey && event.deltaY !== 0 && event.deltaX === 0) {
        event.preventDefault();
        el.scrollLeft = Math.min(Math.max(0, el.scrollWidth - el.clientWidth), Math.max(0, el.scrollLeft + event.deltaY));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const measure = () => {
      const w = el.clientWidth > 0 ? Math.max(120, el.clientWidth - HEADER_COLUMN_WIDTH) : DEFAULT_VIEWPORT_WIDTH_PX;
      const h = el.clientHeight > 0 ? el.clientHeight : DEFAULT_VIEWPORT_HEIGHT_PX;
      setViewport((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      onViewportMeasure(w, h);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return () => el.removeEventListener('wheel', onWheel);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => { el.removeEventListener('wheel', onWheel); observer.disconnect(); };
  }, [onBindScroller, onViewportMeasure]);

  const trackSlice = useMemo(
    () => computeVisibleTracks(tracks, scrollY, viewport.height, trackHeights),
    [tracks, scrollY, viewport.height, trackHeights],
  );

  const budgetedClips = useMemo(
    () => budgetVisibleClipsByTrack(trackSlice.items.map((i) => i.track), clipsByTrack, visibleRange, selection),
    [trackSlice.items, clipsByTrack, visibleRange, selection],
  );
  const draggedClip = useMemo(() => {
    if (!dragPreview) return null;
    for (const list of clipsByTrack.values()) {
      const found = list.find((c) => c.id === dragPreview.clipId);
      if (found) return found;
    }
    return null;
  }, [clipsByTrack, dragPreview]);
  return (
    <div ref={scrollerRef} data-testid="timeline-track-list" data-timeline-drop-zone="true" role="grid" aria-label="Timeline tracks"
      onScroll={(ev) => { const nextX = ev.currentTarget.scrollLeft; const nextY = ev.currentTarget.scrollTop; setScrollY((p) => (Math.abs(nextY - p) >= 24 || nextY === 0 ? nextY : p)); onScrollChange(nextX, nextY); }}
      onClick={() => onClearSelection()} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}
      className="relative isolate min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain quiet-scrollbar bg-canvas-floor">
      <div className="relative inline-flex min-h-full min-w-full flex-col">
        <Ruler frame={frame} fps={fps} durationF={durationF} pxPerFrame={pxPerFrame} contentWidthPx={contentWidthPx}
          visibleRange={visibleRange} dragPreview={dragPreview} onSeek={onSeek} onScrubChange={onScrubChange} />
        {tracks.length === 0 ? (
          // Pinned to the visible viewport (the scroll content is wider than a narrow pane) so its actions stay centered in the pane.
          <div style={{ width: `${viewport.width + HEADER_COLUMN_WIDTH}px` }} className="sticky left-0 z-40 flex flex-1 flex-col bg-canvas-floor">
            <EmptyTimelineActions onAddMedia={onAddEmptyMedia} onGenerateAudio={onGenerateEmptyAudio} />
          </div>
        ) : (
          <div style={{ height: `${trackSlice.totalHeightPx}px` }} className="relative min-w-full shrink-0">
            {trackSlice.items.map(({ track, topPx, heightPx }) => (
              <TrackRow
                key={track.id} projectId={projectId} track={track}
                visibleClips={budgetedClips.get(track.id) ?? []}
                allTrackClips={clipsByTrack.get(track.id) ?? []}
                fps={fps} pxPerFrame={pxPerFrame} contentWidthPx={contentWidthPx}
                topPx={topPx} customHeight={heightPx} scrollX={scrollX} viewportWidthPx={viewport.width}
                derivedRevision={derivedRevision} drawScheduler={drawScheduler}
                selection={selection} trackSelected={selectedTrackId === track.id}
                dragPreview={dragPreview} draggedClip={draggedClip} rangeTool={rangeTool}
                onSelectClip={onSelectClip} onSelectTrack={onSelectTrack}
                onMoveStart={onMoveStart} onTrimStart={onTrimStart}
                onAddTransition={onAddTransition} onToggleMute={onToggleMute}
                onToggleLock={onToggleLock} onToggleDuck={onToggleDuck}
                onGainCommit={onGainCommit} onTrackAudioAction={onTrackAudioAction} onRemoveTrack={onRemoveTrack}
                onClipContextMenu={onClipContextMenu}
              />
            ))}
          </div>
        )}
        {tracks.length > 0 && tracks.length < MAX_TRACKS && (
          <NewTrackLane contentWidthPx={contentWidthPx} pxPerFrame={pxPerFrame} dragPreview={dragPreview} trackCreation={trackCreation} />
        )}
        {tracks.length > 0 && (
          // Carries the name column's surface and divider to the bottom of a tall dock instead of leaving a hole.
          <div aria-hidden style={{ width: `${HEADER_COLUMN_WIDTH}px` }} className="sticky left-0 z-40 min-h-0 flex-1 border-r border-border-strong bg-canvas-panel" />
        )}
        <DropInsertionLine indicator={insertionLine} pxPerFrame={pxPerFrame} />
        <SnapGuide guide={snapGuide} pxPerFrame={pxPerFrame} />
        <Playhead playheadRef={playheadRef} viewportHeightPx={viewport.height} atOrigin={frame === 0 && scrollX <= 0} />
      </div>
    </div>
  );
}
