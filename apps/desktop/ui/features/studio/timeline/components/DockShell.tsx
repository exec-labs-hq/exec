import { useEffect, useMemo, useRef, useState } from 'react';
import type { Clip } from 'exec-video/model';
import { studioSceneStill } from '../../../../platform/tauri/studio/scene-still.js';
import { buildAddNodesToTimelineOps, collectProjectAssets, type TimelineAssetItem } from '../model/add-to-timeline.js';
import { buildInsertMotionBlockOps } from '../model/motion-gallery.js';
import { timelineContentWidthPx } from '../model/extent.js';
import { placeGeneratedAudio } from '../model/generated-audio-placement.js';
import { placementForMode } from '../model/popover-placement.js';
import { selectClipsByTrack } from '../model/timeline-selectors.js';
import { COMPACT_DOCK_WIDTH, DEFAULT_DOCK_HEIGHT, DEFAULT_VIEWPORT_WIDTH_PX, RESIZE_HANDLE_HEIGHT, ZOOM_BAR_DOCK_WIDTH, clampDockHeight, rememberTimelineState } from '../model/timeline-state.js';
import { computeVisibleFrameRange } from '../model/visible-range.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';
import { useBelowWidth } from '../runtime/useBelowWidth.js';
import { useClipRange } from '../runtime/useClipRange.js';
import { useDockActions } from '../runtime/useDockActions.js';
import { useDockDelete } from '../runtime/useDockDelete.js';
import { useDockViewState } from '../runtime/useDockViewState.js';
import { useDockResize } from '../runtime/useDockResize.js';
import { useDerivedRevision } from '../runtime/useDerivedRevision.js';
import { useDockPanels } from '../runtime/useDockPanels.js';
import { useConsolePlayerPopout } from '../runtime/usePlayerPopoutSync.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useTimeline } from '../runtime/useTimeline.js';
import { useTimelineDropTarget } from '../runtime/useTimelineDropTarget.js';
import { useTimelineEdit } from '../runtime/useTimelineEdit.js';
import { useTrackPaneResize } from '../runtime/useTrackPaneResize.js';
import { useTimelineKeys } from '../runtime/useTimelineKeys.js';
import { useTimelineSelection } from '../runtime/useTimelineSelection.js';
import { useVideoProbeForQa } from '../runtime/useVideoProbeForQa.js';
import { useMotion3DTelemetry } from '../runtime/useMotion3DTelemetry.js';
import { DockClipMenu } from './DockClipMenu.js';
import { supportsClipRange } from '../model/clip-range.js';
import type { ClipMenuTarget } from './ClipView.js';
import type { DockShellProps } from './dock-shell-props.js';
import { DockSceneHost } from './DockSceneHost.js';
import { LazyScene3DPresetModal } from './Scene3DLazy.js';
import { TimelineBody } from './TimelineBody.js';
import { TrackList } from './TrackList.js';
import type { TrackCreation } from './TrackPicker.js';
import { TRACK_KINDS } from './track-kinds.js';
import { TransportBar } from './TransportBar.js';
import { ExportButton } from './export/ExportButton.js';

export default function DockShell(props: DockShellProps) {
  const {
    projectId, clientId, project, editor = null, height = DEFAULT_DOCK_HEIGHT, mode: controlledMode, modeLocked = false,
    containerHeight, surfaceVisible = true, editorMediaAccess, popoutContext, preview, externalHover = null,
    initialSelection, initialSnapGuide, onModeChange, onRevealNode, onImportMedia, onFocusPrompt, onCompose, onHeightChange,
  } = props;
  const dockRef = useRef<HTMLElement | null>(null), scrollerRef = useRef<HTMLElement | null>(null);
  const prevByTrackRef = useRef<ReadonlyMap<string, readonly Clip[]> | null>(null);
  const [viewportWidthPx, setViewportWidthPx] = useState(DEFAULT_VIEWPORT_WIDTH_PX);
  const { saved, effectiveMode, setMode, pxPerFrame, setPxPerFrame, scrollX, setScrollX, snap, setSnap, ripple, setRipple, sceneLocation, setSceneLocation } =
    useDockViewState({ projectId, controlledMode, modeLocked, onModeChange });
  const [muted, setMuted] = useState(false), [playerReady, setPlayerReady] = useState(true);
  const [clipMenu, setClipMenu] = useState<(ClipMenuTarget & { clipId: string }) | null>(null), [presetOpen, setPresetOpen] = useState(false);
  const compact = useBelowWidth(dockRef, COMPACT_DOCK_WIDTH);
  const zoomOnBar = !useBelowWidth(dockRef, ZOOM_BAR_DOCK_WIDTH);
  const panels = useDockPanels(compact, editorMediaAccess !== undefined);
  const toggleMotion = () => { panels.set('assets', false); panels.set('storyboard', false); panels.toggle('motion'); };
  const toggleStoryboard = () => { panels.set('assets', false); panels.set('motion', false); panels.toggle('storyboard'); };

  const drawScheduler = useMemo(() => createCanvasDrawScheduler(), []);
  useEffect(() => () => { drawScheduler.dispose(); }, [drawScheduler]);
  useVideoProbeForQa(); useMotion3DTelemetry(dockRef);
  const derivedRevision = useDerivedRevision(projectId);
  const activeSceneId = editorMediaAccess && sceneLocation?.projectId === projectId ? sceneLocation.clipId : undefined;
  const transportSnapRef = useRef({ frame: saved?.playheadFrame ?? 0, playing: false });

  const { timeline, durationF, compiled, scenePreview, motionFragments, compileError, preparingPreview, retryMotionPreview, refreshLeases, verifyFindings, editTimeline } =
    useTimeline(projectId, clientId, project, activeSceneId, transportSnapRef.current.frame, transportSnapRef.current.playing);
  const fps = timeline.settings.fps;
  const { selection, setSelection, selectedTrackId: trackSelection, setSelectedTrackId, selectClip, navigateClip } = useTimelineSelection(timeline.clips, initialSelection);
  const emitPopoutRef = useRef<(f: number, p: boolean, m?: boolean) => void>(() => {});
  const poppedOutNow = Boolean(preview?.open || preview?.windowKey);
  const playhead = usePlayhead({
    fps, durationF, pxPerFrame, initialFrame: saved?.playheadFrame ?? 0, playerReady: poppedOutNow ? true : playerReady, visible: surfaceVisible, scrollerRef,
    onFrameChange: (f) => { rememberTimelineState(projectId, { playheadFrame: f }); },
    onPlayerSeek: (f) => emitPopoutRef.current(f, false, muted), onPlayerPlayChange: (p, f) => emitPopoutRef.current(f, p, muted),
  });
  transportSnapRef.current = { frame: playhead.frame, playing: playhead.playing };
  const popout = useConsolePlayerPopout({ projectId, popoutContext, preview, frame: playhead.frame, playing: playhead.playing, muted, onRemoteSync: (f, p) => playhead.applyRemote(f, p && !activeSceneId) });
  emitPopoutRef.current = popout.emitToPopout;
  useEffect(() => { if (!surfaceVisible && !popout.poppedOut) playhead.pause(); }, [surfaceVisible, popout.poppedOut, playhead.pause]);

  const visibleRange = useMemo(() => computeVisibleFrameRange(scrollX, viewportWidthPx, pxPerFrame, fps), [scrollX, viewportWidthPx, pxPerFrame, fps]);
  const edit = useTimelineEdit({ projectId, clientId, timeline, pxPerFrame, playheadFrame: playhead.frame, snap, ripple, selection, visibleRange, scroller: scrollerRef });
  const drop = useTimelineDropTarget({ timeline, pxPerFrame, scrollX, trackHeights: saved?.trackHeights ?? {}, snap, playheadFrame: playhead.frame, visibleRange, externalHover, onDispatchOps: (ops) => { void edit.dispatchOps(ops); } });
  const assets = useMemo<readonly TimelineAssetItem[]>(() => { void derivedRevision; void timeline; return collectProjectAssets(project, editor); }, [derivedRevision, editor, project, timeline]);
  const actions = useDockActions({
    projectId, clientId, project, timeline, fps, durationF, viewportWidthPx, effectiveMode, surfaceVisible,
    poppedOut: popout.poppedOut, editorMediaAccess, playhead, sceneLocation, setSceneLocation, dockRef, setMode,
    setPxPerFrame, setSnap, setRipple, selectClip, clearClipMenu: () => setClipMenu(null),
    dispatchOps: edit.dispatchOps, onImportMedia, onFocusPrompt,
  });
  const { sceneClip } = actions;
  const rangeAvailable = editorMediaAccess !== 'read' && surfaceVisible && !sceneClip;
  const rangeClipId = selection.size === 1 ? selection.values().next().value : undefined;
  const clipRange = useClipRange({ projectId, available: rangeAvailable, timeline, selectedClipId: rangeClipId, pxPerFrame, scroller: scrollerRef, dispatchOps: edit.dispatchOps });
  const splitSelection = () => { void (clipRange.active ? clipRange.apply('split') : edit.splitAtPlayhead()); };
  const trackPane = useTrackPaneResize(projectId, dockRef);
  const clipsByTrack = useMemo(() => (prevByTrackRef.current = selectClipsByTrack(timeline.clips, prevByTrackRef.current)), [timeline.clips]);
  const canEditTimeline = editorMediaAccess === 'write';
  const trackCreation: TrackCreation | undefined = canEditTimeline
    ? { tracks: timeline.tracks, onAdd: (kind) => { void edit.addTrack(kind, TRACK_KINDS[kind].label); } }
    : undefined;
  const { selectedTrackId, canDeleteTrack, removeTrack, deleteSelection } = useDockDelete({
    tracks: timeline.tracks, clipsByTrack, trackSelection, canEditTimeline, editorMediaAccess, ripple, clipRange, edit, dockRef, setSelection, setSelectedTrackId,
  });

  useTimelineKeys({
    containerRef: dockRef, enabled: surfaceVisible && !sceneClip, onTogglePlay: playhead.togglePlay, onStepFrames: playhead.stepFrames, onShuttle: playhead.shuttle,
    onSplit: splitSelection, onDelete: deleteSelection,
    onMarkRange: clipRange.active && rangeClipId ? (edge) => clipRange.mark(rangeClipId, playhead.frame, edge) : undefined,
    onDuplicate: () => { if (!clipRange.active) void edit.duplicateSelected(); }, onZoomStep: actions.handleZoomStep, onZoomFit: actions.handleZoomFit,
    onToggleRipple: actions.toggleRipple, onToggleSnap: actions.toggleSnap,
    onToggleExpanded: () => setMode(effectiveMode === 'expanded' ? 'dock' : 'expanded'), onOpenInspector: () => panels.set('inspector', true),
    onSeekBoundary: (e) => playhead.seek(e === 'start' ? 0 : durationF), onNavigateClip: navigateClip,
    onClearSelection: () => { if (clipRange.active) clipRange.cancel(); else { setSelection(new Set()); setSelectedTrackId(null); } },
  });

  const contentWidthPx = timelineContentWidthPx({ durationF, fps, pxPerFrame, viewportPx: viewportWidthPx, dragEndFrame: edit.dragPreview && edit.dragPreview.start + edit.dragPreview.dur });
  const clampedHeight = clampDockHeight(height, containerHeight);
  const onResizeDown = useDockResize(clampedHeight, containerHeight, onHeightChange);

  return (
    <section ref={dockRef} tabIndex={sceneClip ? -1 : 0} data-testid="timeline-dock" data-timeline-focus-root="true" data-timeline-mode={effectiveMode} aria-label={sceneClip ? undefined : 'Video timeline'}
      onDoubleClick={actions.onSectionDoubleClick} onKeyDownCapture={actions.onSectionKeyDownCapture} style={effectiveMode === 'expanded' ? undefined : { height: `${clampedHeight}px` }}
      className={`relative flex w-full flex-col border-t border-border bg-canvas-panel text-foreground shadow-canvas-panel outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50 ${effectiveMode === 'expanded' ? 'h-full' : ''}`}>
      <div inert={Boolean(sceneClip)} className={sceneClip ? 'invisible contents' : 'contents'}>
        {effectiveMode === 'dock' && (
          <div role="separator" aria-orientation="horizontal" aria-label="Resize timeline" style={{ height: `${RESIZE_HANDLE_HEIGHT}px` }} onPointerDown={onResizeDown}
            className="relative w-full shrink-0 cursor-ns-resize bg-border/40 transition-colors duration-(--duration-fast) after:absolute after:-inset-y-2 after:inset-x-0 hover:bg-primary/40" />
        )}
        <TransportBar playing={playhead.playing} frame={playhead.frame} durationF={durationF} fps={fps} settings={timeline.settings} muted={muted} snap={snap} ripple={ripple}
          mode={effectiveMode} compact={compact} zoomOnBar={zoomOnBar} pxPerFrame={pxPerFrame} clipCount={timeline.clips.length} verifyFindings={verifyFindings} motionOpen={panels.motion} inspectorOpen={panels.inspector}
          assetsOpen={panels.assets} canPopOutPlayer={popout.canPopOut} playerPoppedOut={popout.poppedOut && !popout.inPreviewTab} onOpenPreview={preview && !popout.poppedOut ? preview.onOpen : undefined}
          exportSlot={<ExportButton projectId={projectId} clientId={clientId} projectTitle={String(project.meta.get('title') ?? 'video')} timeline={timeline} planHash={compiled?.planHash ?? 'empty'}
            placement={placementForMode(effectiveMode)} compact={compact} />}
          onTogglePlay={playhead.togglePlay} onStepFrames={playhead.stepFrames} onToggleMute={() => setMuted((v) => { popout.emitToPopout(playhead.frame, playhead.playing, !v); return !v; })}
          onToggleSnap={actions.toggleSnap} onToggleRipple={actions.toggleRipple} onModeChange={modeLocked ? undefined : setMode} onToggleMotion={toggleMotion}
          onAddScene={canEditTimeline ? () => { void edit.dispatchOps(buildInsertMotionBlockOps({ blockId: 'editable-scene', timeline, playheadFrame: playhead.frame })).then((res) => { if (res && 'created' in res && res.created.at(-1)) selectClip(res.created.at(-1)!, false); }); } : undefined}
          onAddScene3D={canEditTimeline ? () => setPresetOpen(true) : undefined}
          onGenerateAudio={actions.handleEmptyAudio} onImportMedia={onImportMedia ? () => onImportMedia({ startFrame: playhead.frame }) : undefined} trackCreation={trackCreation}
          onToggleInspector={() => panels.toggle('inspector')} onToggleAssets={effectiveMode === 'expanded' && compact ? () => panels.toggle('assets') : undefined}
          onPopOutPlayer={() => { void popout.popOutPlayer(); }} onReturnPlayer={() => { void popout.returnPlayer(); }}
          onZoomStep={actions.handleZoomStep} onZoomSet={actions.handleZoomSet} onZoomFit={actions.handleZoomFit} />
        <TimelineBody projectId={projectId} clientId={clientId} motionFragments={motionFragments} project={project} editor={editor} mode={effectiveMode} timeline={timeline} html={compiled?.html ?? null} planHash={compiled?.planHash ?? 'empty'} compileError={compileError} preparingPreview={preparingPreview} retryMotionPreview={retryMotionPreview}
          playing={!sceneClip && playhead.playing && playhead.rate === 1} frame={playhead.frame} fps={fps} muted={muted} surfaceVisible={surfaceVisible && !sceneClip} playerPoppedOut={popout.poppedOut} playerInPreviewTab={popout.inPreviewTab}
          compact={compact} motionOpen={panels.motion} inspectorOpen={panels.inspector} assetsOpen={panels.assets} storyboardOpen={panels.storyboard} onCloseStoryboard={() => panels.set('storyboard', false)} onSeek={playhead.seek} onRenderStill={canEditTimeline ? (sceneId, revision, atF) => studioSceneStill({ project_id: projectId, client_id: clientId, scene_id: sceneId, expected_revision: revision, at_f: atF }) : undefined} onCommitOps={(ops) => edit.dispatchOps(ops).then((res) => res !== null && 'applied' in res)} selection={selection} selectedTrackId={selectedTrackId} assets={assets} ripple={ripple}
          onPlayerSeconds={(s) => { if (!sceneClip) playhead.syncFromPlayerSeconds(s); }} onPlayerEnded={playhead.pause} onPlaybackError={refreshLeases} onPlayerReadyChange={setPlayerReady}
          onReturnPlayer={() => { void popout.returnPlayer(); }} onCloseMotion={() => panels.set('motion', false)} trackPaneHeight={trackPane.height} onResizeTrackPane={trackPane.onResizeDown}
          onOpenScene={editorMediaAccess && !popout.poppedOut ? actions.openScene : undefined} onRetryAudio={canEditTimeline ? actions.handleRetryAudioClip : undefined}
          generatedAudio={editorMediaAccess && surfaceVisible && !sceneClip ? { clientId, onPlace: canEditTimeline ? async (kind, asset) => edit.dispatchOps(placeGeneratedAudio(timeline, kind, asset)).then((res) => res !== null && 'applied' in res) : undefined } : undefined}
          onAddAsset={(item) => { void edit.dispatchOps(buildAddNodesToTimelineOps([item], timeline)); }}
          onDispatchOps={(ops) => { void edit.dispatchOps(ops).then((res) => { if (res && 'created' in res && res.created[0]) setSelection(new Set([res.created[Math.max(0, res.created.length - 1)]!])); }); }}
          onRevealNode={onRevealNode} onCompose={onCompose} onSelectClip={(id) => selectClip(id, false)}
          editTools={{ snap, ripple, hasSelection: selection.size > 0, canDeleteTrack, onSplit: splitSelection, onDuplicate: () => { void edit.duplicateSelected(); },
            rangeTool: rangeAvailable ? { active: clipRange.active, range: clipRange.range, ready: clipRange.ready, canSplit: clipRange.canSplit, fps, onToggle: clipRange.toggle } : undefined,
            onDelete: () => deleteSelection(), onToggleSnap: actions.toggleSnap, onToggleRipple: actions.toggleRipple }}
          toolRail={{ onShowMedia: () => { panels.set('motion', false); panels.set('storyboard', false); panels.toggle('assets'); }, onShowMotion: toggleMotion, onShowStoryboard: canEditTimeline ? toggleStoryboard : undefined, onGenerateAudio: actions.handleEmptyAudio }}
          trackListNode={
            <TrackList projectId={projectId} tracks={timeline.tracks} clipsByTrack={clipsByTrack} frame={playhead.frame} fps={fps} durationF={durationF} pxPerFrame={pxPerFrame} contentWidthPx={contentWidthPx}
              scrollX={scrollX} initialScrollY={saved?.scrollY ?? 0} trackHeights={saved?.trackHeights ?? {}} visibleRange={visibleRange} derivedRevision={derivedRevision} drawScheduler={drawScheduler}
              selection={selection} selectedTrackId={selectedTrackId} dragPreview={edit.dragPreview} rangeTool={clipRange.tool} snapGuide={edit.snapGuide ?? initialSnapGuide ?? null} insertionLine={drop.insertionLine}
              playheadRef={playhead.playheadRef} onBindScroller={(el) => { scrollerRef.current = el; drop.bindScroller(el); }} onScrollChange={(nextX, nextY) => { setScrollX((p) => (Math.abs(nextX - p) >= 32 || nextX === 0 ? nextX : p)); rememberTimelineState(projectId, { scrollX: nextX, scrollY: nextY }); }}
              onViewportMeasure={setViewportWidthPx} onZoomStep={actions.handleZoomStep} onSeek={playhead.seek} onScrubChange={playhead.setScrubbing}
              onSelectClip={selectClip} onSelectTrack={(id) => { clipRange.clear(); setSelection(new Set()); setSelectedTrackId(id); }} onClearSelection={() => { clipRange.clear(); setSelection(new Set()); setSelectedTrackId(null); setClipMenu(null); }}
              onMoveStart={edit.startClipMoveDrag} onTrimStart={edit.startClipTrimDrag} onAddTransition={(id) => { void edit.addTransition(id); }}
              onToggleMute={(t) => { void edit.toggleTrackMute(t); }} onToggleLock={(t) => { void edit.toggleTrackLock(t); }} onToggleDuck={(t) => { void edit.toggleTrackDuck(t); }}
              onGainCommit={(id, db) => { void edit.setTrackGain(id, db); }} onTrackAudioAction={actions.handleTrackAudioAction} onRemoveTrack={canEditTimeline ? removeTrack : undefined}
              onClipContextMenu={(clip, target) => { if (!clipRange.active || supportsClipRange(clip)) setClipMenu({ ...target, clipId: clip.id }); }} onAddEmptyMedia={() => onImportMedia?.()} onGenerateEmptyAudio={actions.handleEmptyAudio} trackCreation={trackCreation}
              onDragOver={drop.handleDragOver} onDragLeave={drop.handleDragLeave} onDrop={drop.handleDrop} />
          } />
        {clipMenu && (
          <DockClipMenu target={clipMenu} timeline={timeline} playheadFrame={playhead.frame} ripple={ripple} rangeAvailable={rangeAvailable} canEditTimeline={canEditTimeline}
            editorMediaAccess={editorMediaAccess} poppedOut={popout.poppedOut} clipRange={clipRange} actions={actions} edit={edit} onSplit={splitSelection}
            onDelete={() => deleteSelection()} onDeleted={() => setSelection(new Set())} onRevealNode={onRevealNode} onClose={() => setClipMenu(null)} />
        )}
      </div>
      {sceneClip && surfaceVisible && (
        <DockSceneHost key={`${projectId}:${sceneClip.id}`} projectId={projectId} clientId={clientId} motionFragments={motionFragments} clip={sceneClip} timeline={timeline}
          initialFrame={sceneLocation?.frame ?? 0} scenePreview={scenePreview} preparingPreview={preparingPreview} retryMotionPreview={retryMotionPreview}
          canEditTimeline={canEditTimeline} assets={assets} project={project} editor={editor} onBack={actions.closeScene}
          onDispatchOps={editTimeline} onCompose={onCompose} />
      )}
      {canEditTimeline && (
        <LazyScene3DPresetModal open={presetOpen} projectId={projectId} clientId={clientId} playheadFrame={playhead.frame}
          onCreated={(id) => selectClip(id, false)} onClose={() => setPresetOpen(false)} />
      )}
    </section>
  );
}
