import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { MotionClip } from 'exec-video/model';
import { applyScene3DPatch, type Scene3D, type Scene3DPatchOp } from 'exec-video/scene3d';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { ChevronLeftGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { SemanticToken } from '../../../../components/SemanticToken.js';
import { showErrorToast } from '../../../../components/toast.js';
import { studioMotion3dPatch } from '../../../../platform/tauri/studio/motion3d.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { canOpenComposition, sameSourceGroup, sourceDurationFrames } from '../model/imported-composition.js';
import { fitViewerWidthCss } from '../model/layout.js';
import { computeUiMotionVersion, parseScene3DFragment } from '../model/scene3d-ui.js';
import { formatTimecode } from '../model/time-format.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import type { FocusedCompositionProps } from './ImportedCompositionEditor.js';
import { PlaybackControls } from './PlaybackControls.js';
import PlayerSurface from './PlayerSurface.js';
import { Scene3DInspector } from './Scene3DInspector.js';
import { Scene3DTimelineLanes } from './Scene3DTimelineLanes.js';

export interface Scene3DEditorProps extends FocusedCompositionProps {
  readonly projectId?: string | undefined;
  readonly clientId?: string | undefined;
  readonly motionFragments?: Readonly<Record<string, string>> | undefined;
}

export function Scene3DEditor({
  projectId = '', clientId = '', motionFragments, clip, timeline, initialFrame, scenePreview,
  preparingPreview, retryMotionPreview, canEditTimeline, assets, project, editor, onBack, onDispatchOps, onCompose,
}: Scene3DEditorProps) {
  const { width, height, fps } = timeline.settings;
  const durationF = sourceDurationFrames(clip, fps);
  const sectionRef = useRef<HTMLElement | null>(null);
  const epochRef = useRef(0);
  const [playerReady, setPlayerReady] = useState(false);
  const [patching, setPatching] = useState(false);
  const [optimistic, setOptimistic] = useState<{ hash: string; scene: Scene3D } | null>(null);
  const playhead = usePlayhead({ fps, durationF, initialFrame, pxPerFrame: 1, playerReady });
  const { pause, seek } = playhead;
  const frame = Math.min(playhead.frame, Math.max(0, durationF - 1));

  useEffect(() => {
    sectionRef.current?.focus({ preventScroll: true });
    return () => { epochRef.current += 1; };
  }, []);

  const parsedScene = useMemo(
    () => parseScene3DFragment(motionFragments?.[clip.source.hash]),
    [motionFragments, clip.source.hash],
  );
  const scene = optimistic?.hash === clip.source.hash ? optimistic.scene : parsedScene;

  const peers = useMemo(
    () => timeline.clips.filter((item): item is MotionClip => canOpenComposition(item) && !item.scene && sameSourceGroup(item, clip)),
    [clip, timeline.clips],
  );
  const locked = useMemo(() => new Set(timeline.tracks.filter((track) => track.locked).map((track) => track.id)), [timeline.tracks]);
  const editable = canEditTimeline && !locked.has(clip.track);
  const writablePeers = useMemo(() => peers.filter((peer) => peer.id === clip.id || !locked.has(peer.track)), [clip.id, locked, peers]);

  const commitProperties = async (ops: readonly TimelineEditOp[]) => {
    if (!editable) return;
    try {
      const result = await onDispatchOps(ops);
      if (!('error' in result)) return;
    } catch {
      // Closed project or unavailable host surfaces toast below.
    }
    showErrorToast("Couldn't update the timeline. Try again.", 'timeline:edit');
  };

  const commitScenePatch = useCallback(async (
    ops: readonly Scene3DPatchOp[],
    scope: 'single' | 'all' = 'single',
    patchAssets?: Record<string, { hash: string; ext: string; bytes?: number }>,
  ) => {
    if (!editable || !projectId || !clientId || ops.length === 0) return;
    const epoch = epochRef.current;
    const baseHash = clip.source.hash;
    if (scene) setOptimistic({ hash: baseHash, scene: applyScene3DPatch(scene, ops) });
    setPatching(true);
    try {
      await studioMotion3dPatch({
        project_id: projectId,
        client_id: clientId,
        clip_id: clip.id,
        expected_version: computeUiMotionVersion(clip),
        shared_scope: scope,
        ...(patchAssets ? { assets: patchAssets } : {}),
        ops,
      });
      if (epochRef.current === epoch) setPatching(false);
    } catch {
      if (epochRef.current === epoch) {
        setOptimistic(null);
        setPatching(false);
      }
      showErrorToast("Couldn't update the 3D scene. Try again.", 'motion3d:patch');
    }
  }, [clientId, clip, editable, projectId, scene]);

  const handleKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'Escape') { event.preventDefault(); onBack(); return; }
    if (target.closest('button, [role="slider"]')) return;
    if (event.key === ' ') { event.preventDefault(); playhead.togglePlay(); }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault(); playhead.stepFrames(event.key === 'ArrowLeft' ? -1 : 1);
    }
  };

  return (
    <section ref={sectionRef} tabIndex={-1} aria-label="3D scene editor" data-testid="scene3d-editor" onKeyDown={handleKeys}
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-canvas-floor outline-none">
      <header className="grid h-10 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border bg-canvas-panel px-3">
        <nav aria-label="Timeline location" className="flex min-w-0 items-center gap-1.5">
          <button type="button" onClick={onBack}
            className="-ml-2 inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm px-2 py-1 type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" /> Back
          </button>
          <span aria-hidden className="flex shrink-0 text-muted-foreground"><Icon icon={ChevronRightGlyph} size="xsm" color="inherit" /></span>
          <h2 className="truncate type-caption font-semibold text-foreground">{clip.name || '3D scene'}</h2>
          <SemanticToken tone="neutral" size="sm" label="3D scene" />
        </nav>
        <PlaybackControls scene playing={playhead.playing} onTogglePlay={playhead.togglePlay} onStepFrames={playhead.stepFrames} />
        <div className="min-w-0 truncate text-right type-micro tabular-nums text-muted-foreground">
          <output aria-label="Source time" className="font-medium text-foreground">{formatTimecode(frame, fps)}</output>
          <span aria-hidden className="ml-1.5">/ {formatTimecode(durationF, fps)}</span>
        </div>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(10rem,24%,17rem)] grid-rows-1 overflow-hidden">
        <div className="min-h-0 min-w-0 overflow-hidden p-3">
          <div style={{ containerType: 'size' }} className="flex h-full w-full items-center justify-center">
            <div style={{ width: fitViewerWidthCss(width, height), aspectRatio: `${width} / ${height}` }} className="relative overflow-hidden rounded-sm border border-border">
              <PlayerSurface html={scenePreview?.result?.html ?? null} planHash={scenePreview?.result?.planHash ?? 'empty'}
                playing={playhead.playing} frame={frame} fps={fps} muted preparingPreview={!scenePreview && preparingPreview}
                retryMotionPreview={scenePreview ? undefined : retryMotionPreview} onReadyChange={setPlayerReady}
                onPlayerSeconds={playhead.syncFromPlayerSeconds} onPlayerEnded={pause} />
            </div>
          </div>
        </div>
        <fieldset disabled={!editable} aria-label="3D scene properties"
          className="quiet-scrollbar min-h-0 min-w-0 overflow-y-auto overscroll-contain border-l border-border bg-canvas-panel">
          <Scene3DInspector projectId={projectId} clientId={clientId} clip={clip} scene={scene}
            sharedPeers={writablePeers} lockedPeerCount={peers.length - writablePeers.length} timeline={timeline}
            assets={assets} project={project} editor={editor} onDispatchOps={(ops) => { void commitProperties(ops); }}
            onCompose={editable ? onCompose : undefined} onPatch={commitScenePatch} />
        </fieldset>
      </div>
      <div style={{ height: '36%' }} className="flex min-h-32 shrink-0 flex-col border-t border-border-strong bg-canvas-panel">
        {scenePreview?.error && <ErrorNotice title={scenePreview.error} />}
        <Scene3DTimelineLanes clip={clip} peers={peers} scene={scene} fps={fps} durationF={durationF} frame={frame}
          editable={editable} busy={patching} onSeek={(next) => { pause(); seek(next); }}
          onPatch={(ops) => { void commitScenePatch(ops); }} />
      </div>
    </section>
  );
}
