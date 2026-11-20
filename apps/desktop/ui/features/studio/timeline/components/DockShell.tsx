import { useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip } from 'exec-video/model';
import {
  RESIZE_HANDLE_HEIGHT,
  clampDockHeight,
  recallTimelineState,
  rememberTimelineState,
} from '../model/timeline-state.js';
import { DEFAULT_PX_PER_FRAME, clampZoom, frameToPx } from '../model/zoom.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useTimeline } from '../runtime/useTimeline.js';
import { useTimelineKeys } from '../runtime/useTimelineKeys.js';
import PlayerSurface from './PlayerSurface.js';
import { Playhead } from './Playhead.js';
import { Ruler } from './Ruler.js';
import { TrackRow } from './TrackRow.js';
import { TransportBar } from './TransportBar.js';

export interface DockShellProps {
  readonly projectId: string;
  readonly clientId: string;
  readonly project: ProjectDoc;
  readonly height: number;
  readonly containerHeight?: number | undefined;
  readonly surfaceVisible?: boolean | undefined;
  readonly onHeightChange: (nextHeight: number, containerHeight?: number) => void;
  readonly onClose: () => void;
}

export default function DockShell({
  projectId,
  clientId,
  project,
  height,
  containerHeight,
  surfaceVisible = true,
  onHeightChange,
  onClose,
}: DockShellProps) {
  const dockRef = useRef<HTMLElement | null>(null);
  const dragOriginRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const [pxPerFrame, setPxPerFrame] = useState(
    () => recallTimelineState(projectId)?.pxPerFrame ?? DEFAULT_PX_PER_FRAME,
  );
  const [muted, setMuted] = useState(false);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  const { timeline, durationF, compiled, compileError } = useTimeline(projectId, clientId, project);
  const fps = timeline.settings.fps;

  const playhead = usePlayhead({
    fps,
    durationF,
    pxPerFrame,
  });

  useTimelineKeys({
    containerRef: dockRef,
    enabled: surfaceVisible,
    onTogglePlay: playhead.togglePlay,
    onStepFrames: playhead.stepFrames,
  });

  const handleZoomStep = useCallback(
    (factor: number) => {
      setPxPerFrame((prev) => {
        const next = clampZoom(prev * factor);
        rememberTimelineState(projectId, { pxPerFrame: next });
        return next;
      });
    },
    [projectId],
  );

  const clipsByTrack = useMemo(() => {
    const map = new Map<string, Clip[]>();
    for (const clip of timeline.clips) {
      const bucket = map.get(clip.track);
      if (bucket) bucket.push(clip);
      else map.set(clip.track, [clip]);
    }
    return map;
  }, [timeline.clips]);

  const contentWidthPx = Math.max(480, Math.ceil(frameToPx(Math.max(durationF, fps * 10), pxPerFrame)) + 96);
  const clampedHeight = clampDockHeight(height, containerHeight);

  const onResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragOriginRef.current = { startY: event.clientY, startHeight: clampedHeight };
  };

  const onResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const deltaY = origin.startY - event.clientY;
    onHeightChange(origin.startHeight + deltaY, containerHeight);
  };

  const onResizeUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragOriginRef.current = null;
  };

  return (
    <section
      ref={dockRef}
      tabIndex={0}
      data-testid="timeline-dock"
      aria-label="Video timeline"
      style={{ height: `${clampedHeight}px` }}
      className="flex w-full flex-col overflow-hidden border-t border-border bg-canvas-panel text-foreground shadow-canvas-panel outline-none"
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize timeline"
        style={{ height: `${RESIZE_HANDLE_HEIGHT}px` }}
        onPointerDown={onResizeDown}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeUp}
        onPointerCancel={onResizeUp}
        className="w-full shrink-0 cursor-ns-resize bg-border/40 transition-colors hover:bg-primary/40"
      />
      <TransportBar
        playing={playhead.playing}
        frame={playhead.frame}
        durationF={durationF}
        fps={fps}
        muted={muted}
        onTogglePlay={playhead.togglePlay}
        onStepFrames={playhead.stepFrames}
        onToggleMute={() => setMuted((v) => !v)}
        onZoomStep={handleZoomStep}
        onClose={onClose}
      />
      <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
        <div className="flex w-52 shrink-0 flex-col justify-center border-r border-border bg-canvas-panel p-2">
          <PlayerSurface
            html={compiled?.html ?? null}
            planHash={compiled?.planHash ?? 'empty'}
            playing={playhead.playing}
            frame={playhead.frame}
            fps={fps}
            muted={muted}
            surfaceVisible={surfaceVisible}
            onPlayerSeconds={playhead.syncFromPlayerSeconds}
            onPlayerEnded={playhead.pause}
          />
          {compileError && (
            <p role="alert" className="mt-1 truncate type-caption text-destructive">
              {compileError}
            </p>
          )}
        </div>
        <div
          onClick={() => setSelectedClipId(null)}
          className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-canvas-floor"
        >
          <div className="relative inline-flex min-h-full min-w-full flex-col">
            <Ruler
              fps={fps}
              durationF={durationF}
              pxPerFrame={pxPerFrame}
              contentWidthPx={contentWidthPx}
              onSeek={playhead.seek}
              onScrubChange={playhead.setScrubbing}
            />
            {timeline.tracks.length === 0 ? (
              <div className="flex flex-1 items-center justify-center px-4 py-6 type-caption text-muted-foreground">
                No tracks yet. Import video or audio, or ask the agent to build a timeline.
              </div>
            ) : (
              timeline.tracks.map((track) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  clips={clipsByTrack.get(track.id) ?? []}
                  fps={fps}
                  pxPerFrame={pxPerFrame}
                  contentWidthPx={contentWidthPx}
                  selectedClipId={selectedClipId}
                  onSelectClip={setSelectedClipId}
                />
              ))
            )}
            <Playhead playheadRef={playhead.playheadRef} />
          </div>
        </div>
      </div>
    </section>
  );
}
