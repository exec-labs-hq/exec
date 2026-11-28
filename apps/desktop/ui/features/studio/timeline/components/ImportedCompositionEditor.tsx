import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { MotionClip, Timeline } from 'exec-video/model';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { ChevronLeftGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import type { StudioTimelineEditResult, TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { canOpenComposition, sameSourceGroup, sourceDurationFrames } from '../model/imported-composition.js';
import { fitViewerWidthCss } from '../model/layout.js';
import { formatTimecode } from '../model/time-format.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import type { UseTimelineResult } from '../runtime/useTimeline.js';
import { ImportedBeatLanes } from './ImportedBeatLanes.js';
import { MotionInspector } from './MotionInspector.js';
import { PlaybackControls } from './PlaybackControls.js';
import PlayerSurface from './PlayerSurface.js';

export interface FocusedCompositionProps {
  readonly clip: MotionClip;
  readonly timeline: Timeline;
  readonly initialFrame: number;
  readonly scenePreview: UseTimelineResult['scenePreview'];
  readonly preparingPreview: boolean;
  readonly retryMotionPreview: (() => void) | undefined;
  readonly canEditTimeline: boolean;
  readonly assets: readonly TimelineAssetItem[];
  readonly project: ProjectDoc;
  readonly editor: Editor | null;
  readonly onBack: () => void;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => Promise<StudioTimelineEditResult>;
  readonly onCompose?: ((prompt: string) => void) | undefined;
}

export function ImportedCompositionEditor({
  clip, timeline, initialFrame, scenePreview, preparingPreview, retryMotionPreview, canEditTimeline,
  assets, project, editor, onBack, onDispatchOps, onCompose,
}: FocusedCompositionProps) {
  const { width, height, fps } = timeline.settings;
  const durationF = sourceDurationFrames(clip, fps);
  const sectionRef = useRef<HTMLElement | null>(null);
  const [playerReady, setPlayerReady] = useState(false);
  const playhead = usePlayhead({ fps, durationF, initialFrame, pxPerFrame: 1, playerReady });
  useEffect(() => { sectionRef.current?.focus({ preventScroll: true }); }, []);
  const { pause, seek } = playhead;
  const frame = Math.min(playhead.frame, durationF - 1);
  const peers = useMemo(() => timeline.clips.filter((item): item is MotionClip => canOpenComposition(item) && !item.scene && sameSourceGroup(item, clip)),
    [clip, timeline.clips]);
  const locked = useMemo(() => new Set(timeline.tracks.filter((track) => track.locked).map((track) => track.id)), [timeline.tracks]);
  const editable = canEditTimeline && !locked.has(clip.track);
  const writablePeers = useMemo(() => peers.filter((peer) => peer.id === clip.id || !locked.has(peer.track)), [clip.id, locked, peers]);

  const commitProperties = async (ops: readonly TimelineEditOp[]) => {
    if (!editable) return;
    try {
      const result = await onDispatchOps(ops);
      if (!('error' in result)) return;
    } catch {
      // The command may have closed along with the project.
    }
    showErrorToast("Couldn't update the timeline. Try again.", 'timeline:edit');
  };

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
    <section ref={sectionRef} tabIndex={-1} aria-label="Composition editor" data-testid="imported-composition-editor" onKeyDown={handleKeys}
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-canvas-floor outline-none">
      <header className="grid h-10 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border bg-canvas-panel px-3">
        <nav aria-label="Timeline location" className="flex min-w-0 items-center gap-1">
          <button type="button" onClick={onBack}
            className="-ml-2 inline-flex shrink-0 items-center gap-1.5 rounded-sm px-2 py-1 type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" /> Main timeline
          </button>
          <span aria-hidden className="flex shrink-0 text-muted-foreground"><Icon icon={ChevronRightGlyph} size="xsm" color="inherit" /></span>
          <h2 className="truncate type-caption font-semibold text-foreground">{clip.name || 'Composition'}</h2>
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
        <fieldset disabled={!editable} aria-label="Composition properties"
          className="quiet-scrollbar min-h-0 min-w-0 overflow-y-auto overscroll-contain border-l border-border bg-canvas-panel">
          <MotionInspector clip={clip} sharedPeers={writablePeers} lockedPeerCount={peers.length - writablePeers.length}
            project={project} editor={editor} assets={assets} showBeats={false}
            onDispatchOps={(ops) => { void commitProperties(ops); }} onCompose={editable ? onCompose : undefined} />
        </fieldset>
      </div>
      <div style={{ height: '36%' }} className="flex min-h-32 shrink-0 flex-col border-t border-border-strong bg-canvas-panel">
        {scenePreview?.error && <ErrorNotice title={scenePreview.error} />}
        <ImportedBeatLanes clip={clip} peers={peers} fps={fps} durationF={durationF} frame={frame}
          onSeek={(next) => { pause(); seek(next); }} />
      </div>
    </section>
  );
}
