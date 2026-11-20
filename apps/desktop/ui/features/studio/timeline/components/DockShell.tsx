import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, Track } from 'exec-video/model';
import { on } from '../../../../platform/tauri/events.js';
import { studioMediaTranscribe } from '../../../../platform/tauri/studio/generation.js';
import { requestTimelineAudioTarget } from '../../composer/model/audio-target.js';
import { buildAddNodesToTimelineOps, collectProjectAssets, type TimelineAssetItem } from '../model/add-to-timeline.js';
import { DEFAULT_VIEWPORT_WIDTH_PX, RESIZE_HANDLE_HEIGHT } from '../model/layout.js';
import type { SnapGuideLine } from '../model/snap.js';
import { selectClipsByTrack } from '../model/timeline-selectors.js';
import { clampDockHeight, recallTimelineState, rememberTimelineState, type TimelineUiMode } from '../model/timeline-state.js';
import { computeVisibleFrameRange } from '../model/visible-range.js';
import { DEFAULT_PX_PER_FRAME, clampZoom, frameToPx } from '../model/zoom.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { attachOwnerPointerDrag } from '../runtime/pointer-drag.js';
import { useConsolePlayerPopout, type PlayerPopoutContext } from '../runtime/usePlayerPopoutSync.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useTimeline } from '../runtime/useTimeline.js';
import { useTimelineDropTarget, type ExternalTimelineHover } from '../runtime/useTimelineDropTarget.js';
import { useTimelineEdit } from '../runtime/useTimelineEdit.js';
import { useTimelineKeys } from '../runtime/useTimelineKeys.js';
import { useVideoProbeForQa } from '../runtime/useVideoProbeForQa.js';
import { ClipContextMenu } from './ClipContextMenu.js';
import { TimelineBody } from './TimelineBody.js';
import type { TrackAudioAction } from './TrackHeader.js';
import { TrackList } from './TrackList.js';
import { TransportBar } from './TransportBar.js';
import { ExportButton } from './export/ExportButton.js';

export interface TimelineImportTarget { readonly trackId?: string | undefined; readonly startFrame?: number | undefined }

export interface DockShellProps {
  readonly projectId: string; readonly clientId: string; readonly project: ProjectDoc;
  readonly editor?: Editor | null | undefined; readonly height: number; readonly mode?: TimelineUiMode | undefined;
  readonly containerHeight?: number | undefined; readonly surfaceVisible?: boolean | undefined;
  readonly popoutContext?: PlayerPopoutContext | undefined; readonly externalHover?: ExternalTimelineHover | null | undefined;
  readonly initialSelection?: ReadonlySet<string> | undefined; readonly initialSnapGuide?: SnapGuideLine | null | undefined;
  readonly onModeChange?: ((nextMode: TimelineUiMode) => void) | undefined;
  readonly onRevealNode?: ((nodeId: string) => void) | undefined;
  readonly onImportMedia?: ((target?: TimelineImportTarget) => void) | undefined;
  readonly onFocusPrompt?: (() => void) | undefined;
  readonly onCompose?: ((prompt: string) => void) | undefined;
  readonly onHeightChange: (nextHeight: number, containerHeight?: number) => void;
  readonly onClose: () => void;
}

export default function DockShell(props: DockShellProps) {
  const {
    projectId, clientId, project, editor = null, height, mode: controlledMode,
    containerHeight, surfaceVisible = true, popoutContext, externalHover = null,
    initialSelection, initialSnapGuide, onModeChange, onRevealNode, onImportMedia, onFocusPrompt, onCompose, onHeightChange, onClose,
  } = props;
  const dockRef = useRef<HTMLElement | null>(null);
  const cleanupResizeRef = useRef<(() => void) | null>(null);
  const prevByTrackRef = useRef<ReadonlyMap<string, readonly Clip[]> | null>(null);
  const saved = recallTimelineState(projectId);
  const [localMode, setLocalMode] = useState<TimelineUiMode>(() => saved?.mode ?? 'dock');
  const [pxPerFrame, setPxPerFrame] = useState(() => saved?.pxPerFrame ?? DEFAULT_PX_PER_FRAME);
  const [scrollX, setScrollX] = useState(() => saved?.scrollX ?? 0);
  const [viewportWidthPx, setViewportWidthPx] = useState(DEFAULT_VIEWPORT_WIDTH_PX);
  const [snap, setSnap] = useState(() => saved?.snap ?? true);
  const [ripple, setRipple] = useState(() => saved?.ripple ?? false);
  const [muted, setMuted] = useState(false);
  const [motionOpen, setMotionOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => initialSelection ?? new Set());
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [derivedRevision, setDerivedRevision] = useState(0);
  const [clipMenu, setClipMenu] = useState<{ clip: Clip; x: number; y: number } | null>(null);

  const effectiveMode: TimelineUiMode = controlledMode ?? localMode;
  const setMode = useCallback((next: TimelineUiMode) => {
    rememberTimelineState(projectId, { mode: next }); setLocalMode(next); onModeChange?.(next);
  }, [onModeChange, projectId]);
  useEffect(() => { if (controlledMode === undefined) setLocalMode(recallTimelineState(projectId)?.mode ?? 'dock'); }, [controlledMode, projectId]);

  const drawScheduler = useMemo(() => createCanvasDrawScheduler(), []);
  useEffect(() => () => { drawScheduler.dispose(); cleanupResizeRef.current?.(); }, [drawScheduler]);
  useVideoProbeForQa();
  useEffect(() => {
    let alive = true, stop: (() => void) | undefined;
    void on('studio://derived', (ev) => {
      if (alive && ev.projectId === projectId && ev.state === 'ready' && (ev.recipe === 'sprite-v1' || ev.recipe === 'peaks-v1' || ev.recipe === 'poster-v1')) setDerivedRevision((v) => v + 1);
    }).then((fn) => (alive ? (stop = fn) : fn()), () => {});
    return () => { alive = false; stop?.(); };
  }, [projectId]);

  const { timeline, durationF, compiled, compileError, verifyFindings } = useTimeline(projectId, clientId, project);
  const fps = timeline.settings.fps;
  const emitPopoutRef = useRef<(f: number, p: boolean, m?: boolean) => void>(() => {});
  const playhead = usePlayhead({ fps, durationF, pxPerFrame, onPlayerSeek: (f) => emitPopoutRef.current(f, false, muted), onPlayerPlayChange: (p, f) => emitPopoutRef.current(f, p, muted) });
  const popout = useConsolePlayerPopout({ projectId, popoutContext, frame: playhead.frame, playing: playhead.playing, muted, onRemoteSeek: playhead.seek, onRemotePlaying: (p) => (p ? playhead.play() : playhead.pause()) });
  emitPopoutRef.current = popout.emitToPopout;

  const visibleRange = useMemo(() => computeVisibleFrameRange(scrollX, viewportWidthPx, pxPerFrame, fps), [scrollX, viewportWidthPx, pxPerFrame, fps]);
  const edit = useTimelineEdit({ projectId, clientId, timeline, pxPerFrame, playheadFrame: playhead.frame, snap, ripple, selection, visibleRange });
  const drop = useTimelineDropTarget({ timeline, pxPerFrame, scrollX, trackHeights: saved?.trackHeights ?? {}, snap, playheadFrame: playhead.frame, visibleRange, externalHover, onDispatchOps: (ops) => { void edit.dispatchOps(ops); } });
  const assets = useMemo<readonly TimelineAssetItem[]>(() => { void derivedRevision; void timeline; return collectProjectAssets(project, editor); }, [derivedRevision, editor, project, timeline]);

  const handleZoomStep = useCallback((f: number) => setPxPerFrame((prev) => { const next = clampZoom(prev * f); rememberTimelineState(projectId, { pxPerFrame: next }); return next; }), [projectId]);
  const handleZoomFit = useCallback(() => { const next = clampZoom((viewportWidthPx - 48) / Math.max(fps * 5, durationF)); setPxPerFrame(next); rememberTimelineState(projectId, { pxPerFrame: next }); }, [durationF, fps, projectId, viewportWidthPx]);
  const toggleSnap = useCallback(() => setSnap((p) => { rememberTimelineState(projectId, { snap: !p }); return !p; }), [projectId]);
  const toggleRipple = useCallback(() => setRipple((p) => { rememberTimelineState(projectId, { ripple: !p }); return !p; }), [projectId]);
  const handleSelectClip = useCallback((clipId: string, additive: boolean) => {
    setSelectedTrackId(null);
    setSelection((prev) => {
      if (!additive) return prev.size === 1 && prev.has(clipId) ? prev : new Set([clipId]);
      const next = new Set(prev); if (next.has(clipId)) next.delete(clipId); else next.add(clipId); return next;
    });
  }, []);
  const navigateClip = useCallback((dir: -1 | 1) => {
    const ordered = [...timeline.clips].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
    if (!ordered.length) return;
    const curIdx = [...selection][0] ? ordered.findIndex((c) => c.id === [...selection][0]) : -1;
    setSelection(new Set([ordered[curIdx < 0 ? 0 : Math.max(0, Math.min(ordered.length - 1, curIdx + dir))]!.id]));
  }, [timeline.clips, selection]);

  const handleTrackAudioAction = useCallback((track: Track, action: TrackAudioAction) => {
    if (action === 'import') { onImportMedia?.({ trackId: track.id, startFrame: playhead.frame }); return; }
    if (effectiveMode === 'expanded') setMode('dock');
    requestTimelineAudioTarget({ projectId, kind: action, trackId: track.id, trackName: track.name, startFrame: playhead.frame });
    onFocusPrompt?.();
  }, [effectiveMode, onFocusPrompt, onImportMedia, playhead.frame, projectId, setMode]);

  const handleEmptyAudio = useCallback((kind: 'music' | 'voice') => {
    if (effectiveMode === 'expanded') setMode('dock');
    requestTimelineAudioTarget({ projectId, kind, startFrame: playhead.frame });
    onFocusPrompt?.();
  }, [effectiveMode, onFocusPrompt, playhead.frame, projectId, setMode]);

  const handleTranscribeClip = useCallback((clip: Clip) => {
    void studioMediaTranscribe({ project_id: projectId, client_id: clientId, request: { kind: 'transcribe', clip: clip.id, to_captions: true } }).catch(() => {});
  }, [clientId, projectId]);

  useTimelineKeys({
    containerRef: dockRef, enabled: surfaceVisible, onTogglePlay: playhead.togglePlay, onStepFrames: playhead.stepFrames, onShuttle: playhead.shuttle,
    onSplit: () => { void edit.splitAtPlayhead(); }, onDelete: (r) => { void edit.deleteSelected(r); setSelection(new Set()); },
    onDuplicate: () => { void edit.duplicateSelected(); }, onZoomStep: handleZoomStep, onZoomFit: handleZoomFit, onToggleRipple: toggleRipple, onToggleSnap: toggleSnap,
    onToggleExpanded: () => setMode(effectiveMode === 'expanded' ? 'dock' : 'expanded'), onOpenInspector: () => setInspectorOpen(true),
    onSeekBoundary: (e) => playhead.seek(e === 'start' ? 0 : durationF), onNavigateClip: navigateClip, onClearSelection: () => { setSelection(new Set()); setSelectedTrackId(null); },
  });

  const clipsByTrack = useMemo(() => (prevByTrackRef.current = selectClipsByTrack(timeline.clips, prevByTrackRef.current)), [timeline.clips]);
  const contentWidthPx = Math.max(480, Math.ceil(frameToPx(Math.max(durationF, fps * 10), pxPerFrame)) + 96);
  const clampedHeight = clampDockHeight(height, containerHeight);
  const onResizeDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || effectiveMode === 'expanded') return;
    event.preventDefault(); cleanupResizeRef.current?.();
    const startY = event.clientY;
    cleanupResizeRef.current = attachOwnerPointerDrag(event.currentTarget.ownerDocument, { onMove: (ev) => onHeightChange(clampedHeight + (startY - ev.clientY), containerHeight), onEnd: () => { cleanupResizeRef.current = null; } });
  };
  const menuTrackLocked = clipMenu ? Boolean(timeline.tracks.find((t) => t.id === clipMenu.clip.track)?.locked) : false;

  return (
    <section ref={dockRef} tabIndex={0} data-testid="timeline-dock" data-timeline-focus-root="true" data-timeline-mode={effectiveMode} aria-label="Video timeline"
      style={effectiveMode === 'expanded' ? undefined : { height: `${clampedHeight}px` }}
      className={`flex w-full flex-col overflow-hidden border-t border-border bg-canvas-panel text-foreground shadow-canvas-panel outline-none ${effectiveMode === 'expanded' ? 'h-full' : ''}`}>
      {effectiveMode === 'dock' && (
        <div role="separator" aria-orientation="horizontal" aria-label="Resize timeline" style={{ height: `${RESIZE_HANDLE_HEIGHT}px` }} onPointerDown={onResizeDown}
          className="w-full shrink-0 cursor-ns-resize bg-border/40 transition-colors duration-(--duration-fast) hover:bg-primary/40" />
      )}
      <TransportBar playing={playhead.playing} frame={playhead.frame} durationF={durationF} fps={fps} settings={timeline.settings} muted={muted} snap={snap} ripple={ripple}
        mode={effectiveMode} clipCount={timeline.clips.length} verifyFindings={verifyFindings} motionOpen={motionOpen} inspectorOpen={inspectorOpen} canPopOutPlayer={popout.canPopOut} playerPoppedOut={popout.poppedOut}
        exportSlot={<ExportButton projectId={projectId} clientId={clientId} projectTitle={String(project.meta.get('title') ?? 'video')} timeline={timeline} planHash={compiled?.planHash ?? 'empty'} />}
        onTogglePlay={playhead.togglePlay} onStepFrames={playhead.stepFrames} onToggleMute={() => setMuted((v) => { popout.emitToPopout(playhead.frame, playhead.playing, !v); return !v; })}
        onToggleSnap={toggleSnap} onToggleRipple={toggleRipple} onModeChange={setMode} onToggleMotion={() => setMotionOpen((v) => !v)} onToggleInspector={() => setInspectorOpen((v) => !v)}
        onPopOutPlayer={() => { void popout.popOutPlayer(); }} onReturnPlayer={() => { void popout.returnPlayer(); }} onZoomStep={handleZoomStep} onClose={onClose} />
      <TimelineBody projectId={projectId} project={project} editor={editor} mode={effectiveMode} timeline={timeline} html={compiled?.html ?? null} planHash={compiled?.planHash ?? 'empty'} compileError={compileError}
        playing={playhead.playing && playhead.rate === 1} frame={playhead.frame} fps={fps} muted={muted} surfaceVisible={surfaceVisible} playerPoppedOut={popout.poppedOut}
        motionOpen={motionOpen} inspectorOpen={inspectorOpen} selection={selection} selectedTrackId={selectedTrackId} assets={assets} ripple={ripple}
        onPlayerSeconds={playhead.syncFromPlayerSeconds} onPlayerEnded={playhead.pause} onReturnPlayer={() => { void popout.returnPlayer(); }} onCloseMotion={() => setMotionOpen(false)}
        onAddAsset={(item) => { void edit.dispatchOps(buildAddNodesToTimelineOps([item], timeline)); }}
        onDispatchOps={(ops) => { void edit.dispatchOps(ops).then((res) => { if (res && 'created' in res && res.created[0]) setSelection(new Set([res.created[Math.max(0, res.created.length - 1)]!])); }); }}
        onRevealNode={onRevealNode} onCompose={onCompose}
        trackListNode={
          <TrackList projectId={projectId} tracks={timeline.tracks} clipsByTrack={clipsByTrack} fps={fps} durationF={durationF} pxPerFrame={pxPerFrame} contentWidthPx={contentWidthPx}
            scrollX={scrollX} trackHeights={saved?.trackHeights ?? {}} visibleRange={visibleRange} derivedRevision={derivedRevision} drawScheduler={drawScheduler}
            selection={selection} selectedTrackId={selectedTrackId} dragPreview={edit.dragPreview} snapGuide={edit.snapGuide ?? initialSnapGuide ?? null} insertionLine={drop.insertionLine}
            playheadRef={playhead.playheadRef} onBindScroller={drop.bindScroller} onScrollChange={(nextX) => { setScrollX(nextX); rememberTimelineState(projectId, { scrollX: nextX }); }}
            onViewportMeasure={setViewportWidthPx} onZoomStep={handleZoomStep} onSeek={playhead.seek} onScrubChange={playhead.setScrubbing}
            onSelectClip={handleSelectClip} onSelectTrack={(id) => { setSelection(new Set()); setSelectedTrackId(id); }} onClearSelection={() => { setSelection(new Set()); setSelectedTrackId(null); setClipMenu(null); }}
            onMoveStart={edit.startClipMoveDrag} onTrimStart={edit.startClipTrimDrag} onAddTransition={(id) => { void edit.addTransition(id); }}
            onToggleMute={(t) => { void edit.toggleTrackMute(t); }} onToggleLock={(t) => { void edit.toggleTrackLock(t); }} onToggleDuck={(t) => { void edit.toggleTrackDuck(t); }}
            onGainCommit={(id, db) => { void edit.setTrackGain(id, db); }} onTrackAudioAction={handleTrackAudioAction}
            onClipContextMenu={(clip, x, y) => setClipMenu({ clip, x, y })} onAddEmptyMedia={() => onImportMedia?.()} onGenerateEmptyAudio={handleEmptyAudio}
            onDragOver={drop.handleDragOver} onDragLeave={drop.handleDragLeave} onDrop={drop.handleDrop} />
        }
      />
      {clipMenu && (
        <ClipContextMenu clip={clipMenu.clip} x={clipMenu.x} y={clipMenu.y} locked={menuTrackLocked}
          onCaptions={handleTranscribeClip} onSplit={() => { void edit.splitAtPlayhead(); }}
          onDuplicate={() => { void edit.duplicateSelected(); }} onDelete={() => { void edit.deleteSelected(ripple); setSelection(new Set()); }}
          onRevealNode={onRevealNode} onClose={() => setClipMenu(null)} />
      )}
    </section>
  );
}
