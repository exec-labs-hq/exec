import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip } from 'exec-video/model';
import { on } from '../../../../platform/tauri/events.js';
import { DEFAULT_VIEWPORT_WIDTH_PX, PLAYER_COLUMN_WIDTH, RESIZE_HANDLE_HEIGHT } from '../model/layout.js';
import type { SnapGuideLine } from '../model/snap.js';
import { selectClipsByTrack } from '../model/timeline-selectors.js';
import { clampDockHeight, recallTimelineState, rememberTimelineState } from '../model/timeline-state.js';
import { computeVisibleFrameRange } from '../model/visible-range.js';
import { DEFAULT_PX_PER_FRAME, clampZoom, frameToPx } from '../model/zoom.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { attachOwnerPointerDrag } from '../runtime/pointer-drag.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useTimeline } from '../runtime/useTimeline.js';
import { useTimelineEdit } from '../runtime/useTimelineEdit.js';
import { useTimelineKeys } from '../runtime/useTimelineKeys.js';
import PlayerSurface from './PlayerSurface.js';
import { TrackList } from './TrackList.js';
import { TransportBar } from './TransportBar.js';

export interface DockShellProps {
  readonly projectId: string;
  readonly clientId: string;
  readonly project: ProjectDoc;
  readonly height: number;
  readonly containerHeight?: number | undefined;
  readonly surfaceVisible?: boolean | undefined;
  readonly initialSelection?: ReadonlySet<string> | undefined;
  readonly initialSnapGuide?: SnapGuideLine | null | undefined;
  readonly onHeightChange: (nextHeight: number, containerHeight?: number) => void;
  readonly onClose: () => void;
}

export default function DockShell({
  projectId, clientId, project, height, containerHeight, surfaceVisible = true,
  initialSelection, initialSnapGuide, onHeightChange, onClose,
}: DockShellProps) {
  const dockRef = useRef<HTMLElement | null>(null);
  const cleanupResizeRef = useRef<(() => void) | null>(null);
  const prevByTrackRef = useRef<ReadonlyMap<string, readonly Clip[]> | null>(null);
  const saved = recallTimelineState(projectId);
  const [pxPerFrame, setPxPerFrame] = useState(() => saved?.pxPerFrame ?? DEFAULT_PX_PER_FRAME);
  const [scrollX, setScrollX] = useState(() => saved?.scrollX ?? 0);
  const [viewportWidthPx, setViewportWidthPx] = useState(DEFAULT_VIEWPORT_WIDTH_PX);
  const [snap, setSnap] = useState(() => saved?.snap ?? true);
  const [ripple, setRipple] = useState(() => saved?.ripple ?? false);
  const [muted, setMuted] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => initialSelection ?? new Set());
  const [derivedRevision, setDerivedRevision] = useState(0);

  const drawScheduler = useMemo(() => createCanvasDrawScheduler(), []);
  useEffect(() => () => { drawScheduler.dispose(); cleanupResizeRef.current?.(); }, [drawScheduler]);

  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    void on('studio://derived', (ev) => {
      if (!alive || ev.projectId !== projectId || ev.state !== 'ready') return;
      if (ev.recipe === 'sprite-v1' || ev.recipe === 'peaks-v1' || ev.recipe === 'poster-v1') setDerivedRevision((v) => v + 1);
    }).then((unlisten) => (alive ? (stop = unlisten) : unlisten()), () => {});
    return () => { alive = false; stop?.(); };
  }, [projectId]);

  const { timeline, durationF, compiled, compileError } = useTimeline(projectId, clientId, project);
  const fps = timeline.settings.fps;
  const playhead = usePlayhead({ fps, durationF, pxPerFrame });
  const visibleRange = useMemo(() => computeVisibleFrameRange(scrollX, viewportWidthPx, pxPerFrame, fps), [scrollX, viewportWidthPx, pxPerFrame, fps]);
  const edit = useTimelineEdit({ projectId, clientId, timeline, pxPerFrame, playheadFrame: playhead.frame, snap, ripple, selection, visibleRange });

  const handleZoomStep = useCallback((factor: number) => {
    setPxPerFrame((prev) => { const next = clampZoom(prev * factor); rememberTimelineState(projectId, { pxPerFrame: next }); return next; });
  }, [projectId]);

  const handleZoomFit = useCallback(() => {
    const next = clampZoom((viewportWidthPx - 48) / Math.max(fps * 5, durationF));
    setPxPerFrame(next);
    rememberTimelineState(projectId, { pxPerFrame: next });
  }, [durationF, fps, projectId, viewportWidthPx]);

  const toggleSnap = useCallback(() => setSnap((prev) => { rememberTimelineState(projectId, { snap: !prev }); return !prev; }), [projectId]);
  const toggleRipple = useCallback(() => setRipple((prev) => { rememberTimelineState(projectId, { ripple: !prev }); return !prev; }), [projectId]);

  const handleSelectClip = useCallback((clipId: string, additive: boolean) => {
    setSelection((prev) => {
      if (!additive) return prev.size === 1 && prev.has(clipId) ? prev : new Set([clipId]);
      const next = new Set(prev);
      if (next.has(clipId)) next.delete(clipId); else next.add(clipId);
      return next;
    });
  }, []);

  const navigateClip = useCallback((direction: -1 | 1) => {
    const ordered = [...timeline.clips].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
    if (ordered.length === 0) return;
    const first = [...selection][0];
    const curIdx = first ? ordered.findIndex((c) => c.id === first) : -1;
    setSelection(new Set([ordered[curIdx < 0 ? 0 : Math.max(0, Math.min(ordered.length - 1, curIdx + direction))]!.id]));
  }, [timeline.clips, selection]);

  useTimelineKeys({
    containerRef: dockRef, enabled: surfaceVisible, onTogglePlay: playhead.togglePlay, onStepFrames: playhead.stepFrames,
    onShuttle: playhead.shuttle, onSplit: () => { void edit.splitAtPlayhead(); },
    onDelete: (withRipple) => { void edit.deleteSelected(withRipple); setSelection(new Set()); },
    onDuplicate: () => { void edit.duplicateSelected(); }, onZoomStep: handleZoomStep, onZoomFit: handleZoomFit,
    onToggleRipple: toggleRipple, onToggleSnap: toggleSnap, onSeekBoundary: (e) => playhead.seek(e === 'start' ? 0 : durationF),
    onNavigateClip: navigateClip, onClearSelection: () => setSelection(new Set()),
  });

  const clipsByTrack = useMemo(() => {
    const next = selectClipsByTrack(timeline.clips, prevByTrackRef.current);
    prevByTrackRef.current = next;
    return next;
  }, [timeline.clips]);

  const contentWidthPx = Math.max(480, Math.ceil(frameToPx(Math.max(durationF, fps * 10), pxPerFrame)) + 96);
  const clampedHeight = clampDockHeight(height, containerHeight);

  const onResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    cleanupResizeRef.current?.();
    const startY = event.clientY;
    const startHeight = clampedHeight;
    cleanupResizeRef.current = attachOwnerPointerDrag(event.currentTarget.ownerDocument, {
      onMove: (ev) => onHeightChange(startHeight + (startY - ev.clientY), containerHeight),
      onEnd: () => { cleanupResizeRef.current = null; },
    });
  };

  return (
    <section
      ref={dockRef} tabIndex={0} data-testid="timeline-dock" data-timeline-focus-root="true" aria-label="Video timeline"
      style={{ height: `${clampedHeight}px` }}
      className="flex w-full flex-col overflow-hidden border-t border-border bg-canvas-panel text-foreground shadow-canvas-panel outline-none"
    >
      <div
        role="separator" aria-orientation="horizontal" aria-label="Resize timeline" style={{ height: `${RESIZE_HANDLE_HEIGHT}px` }}
        onPointerDown={onResizeDown}
        className="w-full shrink-0 cursor-ns-resize bg-border/40 transition-colors duration-(--duration-fast) hover:bg-primary/40"
      />
      <TransportBar
        playing={playhead.playing} frame={playhead.frame} durationF={durationF} fps={fps} muted={muted}
        snap={snap} ripple={ripple} onTogglePlay={playhead.togglePlay} onStepFrames={playhead.stepFrames}
        onToggleMute={() => setMuted((v) => !v)} onToggleSnap={toggleSnap} onToggleRipple={toggleRipple}
        onZoomStep={handleZoomStep} onClose={onClose}
      />
      <div className="flex min-h-0 flex-1 items-stretch overflow-hidden">
        <div style={{ width: `${PLAYER_COLUMN_WIDTH}px` }} className="flex shrink-0 flex-col justify-center border-r border-border bg-canvas-panel p-2">
          <PlayerSurface
            html={compiled?.html ?? null} planHash={compiled?.planHash ?? 'empty'} playing={playhead.playing && playhead.rate === 1}
            frame={playhead.frame} fps={fps} muted={muted} surfaceVisible={surfaceVisible}
            onPlayerSeconds={playhead.syncFromPlayerSeconds} onPlayerEnded={playhead.pause}
          />
          {compileError && <p role="alert" className="mt-1 truncate type-caption text-destructive">{compileError}</p>}
        </div>
        <TrackList
          projectId={projectId} tracks={timeline.tracks} clipsByTrack={clipsByTrack} fps={fps} durationF={durationF}
          pxPerFrame={pxPerFrame} contentWidthPx={contentWidthPx} scrollX={scrollX} trackHeights={saved?.trackHeights ?? {}}
          visibleRange={visibleRange} derivedRevision={derivedRevision} drawScheduler={drawScheduler}
          selection={selection} dragPreview={edit.dragPreview} snapGuide={edit.snapGuide ?? initialSnapGuide ?? null}
          playheadRef={playhead.playheadRef}
          onScrollChange={(nextX) => { setScrollX(nextX); rememberTimelineState(projectId, { scrollX: nextX }); }}
          onViewportMeasure={setViewportWidthPx} onZoomStep={handleZoomStep} onSeek={playhead.seek} onScrubChange={playhead.setScrubbing}
          onSelectClip={handleSelectClip} onClearSelection={() => setSelection(new Set())}
          onMoveStart={edit.startClipMoveDrag} onTrimStart={edit.startClipTrimDrag}
          onAddTransition={(id) => { void edit.addTransition(id); }}
          onToggleMute={(t) => { void edit.toggleTrackMute(t); }} onToggleLock={(t) => { void edit.toggleTrackLock(t); }}
          onGainCommit={(id, db) => { void edit.setTrackGain(id, db); }}
        />
      </div>
    </section>
  );
}
