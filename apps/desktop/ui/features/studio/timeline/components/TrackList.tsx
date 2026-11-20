import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import type { Clip, Fps, Track } from 'exec-video/model';
import type { TimelineDropInsertionLineState } from '../model/drop-insert.js';
import { DEFAULT_VIEWPORT_HEIGHT_PX, DEFAULT_VIEWPORT_WIDTH_PX, HEADER_COLUMN_WIDTH } from '../model/layout.js';
import type { SnapGuideLine } from '../model/snap.js';
import { budgetVisibleClipsByTrack, computeVisibleTracks, type VisibleFrameRange } from '../model/visible-range.js';
import type { CanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import type { ClipDragPreview } from '../runtime/useTimelineEdit.js';
import { DropInsertionLine } from './DropInsertionLine.js';
import { EmptyTimelineActions } from './EmptyTimelineActions.js';
import { Playhead } from './Playhead.js';
import { Ruler } from './Ruler.js';
import { SnapGuide } from './SnapGuide.js';
import type { TrackAudioAction } from './TrackHeader.js';
import { TrackRow } from './TrackRow.js';

export interface TrackListProps {
  readonly projectId: string;
  readonly tracks: readonly Track[];
  readonly clipsByTrack: ReadonlyMap<string, readonly Clip[]>;
  readonly fps: Fps;
  readonly durationF: number;
  readonly pxPerFrame: number;
  readonly contentWidthPx: number;
  readonly scrollX: number;
  readonly trackHeights: Readonly<Record<string, number>>;
  readonly visibleRange: VisibleFrameRange;
  readonly derivedRevision: number;
  readonly drawScheduler: CanvasDrawScheduler;
  readonly selection: ReadonlySet<string>;
  readonly selectedTrackId?: string | null;
  readonly dragPreview: ClipDragPreview | null;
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
  readonly onClipContextMenu?: ((clip: Clip, x: number, y: number) => void) | undefined;
  readonly onAddEmptyMedia?: (() => void) | undefined;
  readonly onGenerateEmptyAudio?: ((kind: 'music' | 'voice') => void) | undefined;
  readonly onDragOver?: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onDragLeave?: (event: ReactDragEvent<HTMLDivElement>) => void;
  readonly onDrop?: (event: ReactDragEvent<HTMLDivElement>) => void;
}

export function TrackList({
  projectId, tracks, clipsByTrack, fps, durationF, pxPerFrame, contentWidthPx, scrollX,
  trackHeights, visibleRange, derivedRevision, drawScheduler, selection, selectedTrackId,
  dragPreview, snapGuide, insertionLine = null, playheadRef, onBindScroller,
  onScrollChange, onViewportMeasure, onZoomStep, onSeek, onScrubChange,
  onSelectClip, onSelectTrack, onClearSelection, onMoveStart, onTrimStart,
  onAddTransition, onToggleMute, onToggleLock, onToggleDuck, onGainCommit,
  onTrackAudioAction, onClipContextMenu, onAddEmptyMedia, onGenerateEmptyAudio,
  onDragOver, onDragLeave, onDrop,
}: TrackListProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [scrollY, setScrollY] = useState(0);
  const [viewport, setViewport] = useState({ width: DEFAULT_VIEWPORT_WIDTH_PX, height: DEFAULT_VIEWPORT_HEIGHT_PX });

  useEffect(() => {
    const el = scrollerRef.current;
    onBindScroller?.(el);
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth > 0 ? Math.max(120, el.clientWidth - HEADER_COLUMN_WIDTH) : DEFAULT_VIEWPORT_WIDTH_PX;
      const h = el.clientHeight > 0 ? el.clientHeight : DEFAULT_VIEWPORT_HEIGHT_PX;
      setViewport((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      onViewportMeasure(w, h);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onBindScroller, onViewportMeasure]);

  const trackSlice = useMemo(
    () => computeVisibleTracks(tracks, scrollY, viewport.height, trackHeights),
    [tracks, scrollY, viewport.height, trackHeights],
  );

  const budgetedClips = useMemo(
    () => budgetVisibleClipsByTrack(trackSlice.items.map((i) => i.track), clipsByTrack, visibleRange, selection),
    [trackSlice.items, clipsByTrack, visibleRange, selection],
  );

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      onZoomStep(event.deltaY < 0 ? 1.15 : 0.87);
    } else if (event.shiftKey && scrollerRef.current && event.deltaY !== 0 && event.deltaX === 0) {
      scrollerRef.current.scrollLeft = Math.max(0, scrollerRef.current.scrollLeft + event.deltaY);
    }
  };

  return (
    <div
      ref={scrollerRef}
      data-testid="timeline-track-list"
      data-timeline-drop-zone="true"
      role="grid"
      aria-label="Timeline tracks"
      onScroll={(ev) => {
        const nextX = ev.currentTarget.scrollLeft;
        const nextY = ev.currentTarget.scrollTop;
        setScrollY(nextY);
        onScrollChange(nextX, nextY);
      }}
      onWheel={handleWheel}
      onClick={() => onClearSelection()}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-canvas-floor"
    >
      <div className="relative inline-flex min-h-full min-w-full flex-col">
        <Ruler
          fps={fps} durationF={durationF} pxPerFrame={pxPerFrame}
          contentWidthPx={contentWidthPx} visibleRange={visibleRange}
          onSeek={onSeek} onScrubChange={onScrubChange}
        />
        {tracks.length === 0 ? (
          <EmptyTimelineActions onAddMedia={onAddEmptyMedia} onGenerateAudio={onGenerateEmptyAudio} />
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
                dragPreview={dragPreview}
                onSelectClip={onSelectClip} onSelectTrack={onSelectTrack}
                onMoveStart={onMoveStart} onTrimStart={onTrimStart}
                onAddTransition={onAddTransition} onToggleMute={onToggleMute}
                onToggleLock={onToggleLock} onToggleDuck={onToggleDuck}
                onGainCommit={onGainCommit} onTrackAudioAction={onTrackAudioAction}
                onClipContextMenu={onClipContextMenu}
              />
            ))}
          </div>
        )}
        <DropInsertionLine indicator={insertionLine} pxPerFrame={pxPerFrame} />
        <SnapGuide guide={snapGuide} pxPerFrame={pxPerFrame} />
        <Playhead playheadRef={playheadRef} />
      </div>
    </div>
  );
}
