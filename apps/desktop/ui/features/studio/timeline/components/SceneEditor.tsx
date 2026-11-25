import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { MAX_SCENE_LAYERS, SCENE_TICKS, type MotionClip, type MotionScene, type SceneLayer, type TimelineSettings } from 'exec-video/model';
import type { StudioTimelineEditResult, TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../components/IconAction.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import {
  AddImageGlyph, ChevronDownGlyph, ChevronLeftGlyph, ChevronRightGlyph, ShapeGlyph, TextLayerGlyph,
} from '../../../../components/icons/index.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { fitViewerWidthCss } from '../model/layout.js';
import { getSceneImageAssets, makeSceneLayer } from '../model/scene-layer-creation.js';
import { formatTimecode } from '../model/time-format.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useSceneEdits } from '../runtime/useSceneEdits.js';
import { PlaybackControls } from './PlaybackControls.js';
import PlayerSurface from './PlayerSurface.js';
import { SceneLayerInspector } from './scene/SceneLayerInspector.js';
import { SceneLayerTimeline } from './scene/SceneLayerTimeline.js';
import { SceneStage } from './scene/SceneStage.js';

interface SceneEditorProps {
  readonly clip: MotionClip & { scene: MotionScene };
  readonly settings: TimelineSettings;
  readonly initialFrame: number;
  readonly html: string | null;
  readonly planHash: string;
  readonly previewError: string | null;
  readonly preparingPreview: boolean;
  readonly retryMotionPreview: (() => void) | undefined;
  readonly editable: boolean;
  readonly assets: readonly TimelineAssetItem[];
  readonly onBack: () => void;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => Promise<StudioTimelineEditResult>;
}

const HEADER_GRID = { gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)' };
const BODY_GRID = { gridTemplateColumns: 'minmax(0, 1fr) clamp(10rem, 24%, 17rem)' };
const BACK_BUTTON = '-ml-2 inline-flex w-fit items-center gap-1.5 rounded-sm px-2 py-1 type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40';
const BUTTON = 'inline-flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-sm px-2 type-caption font-medium text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40';

export function SceneEditor({ clip, settings, initialFrame, html, planHash, previewError, preparingPreview,
  retryMotionPreview, editable, assets, onBack, onDispatchOps }: SceneEditorProps) {
  const { scene } = clip;
  const { width, height, fps } = settings;
  const [selected, setSelected] = useState<{ id: string; at: number | null } | null>(null);
  const [image, setImage] = useState('');
  const sectionRef = useRef<HTMLElement | null>(null);
  const edits = useSceneEdits(clip, editable, onDispatchOps);
  const canEdit = editable && !edits.pending;
  const canAdd = canEdit && scene.layers.length < MAX_SCENE_LAYERS;
  const images = getSceneImageAssets(assets);
  const imageAsset = images.find((asset) => asset.hash === image);
  const layer = scene.layers.find(({ id }) => id === selected?.id) ?? null;
  const selectedKeyframeAt = layer?.keyframes.some(({ at }) => at === selected?.at) ? selected!.at : null;
  const playhead = usePlayhead({ fps, durationF: clip.dur, pxPerFrame: 1 });
  const { seek, pause } = playhead;
  useEffect(() => { seek(initialFrame); sectionRef.current?.focus({ preventScroll: true }); }, [initialFrame, seek]);

  const selectLayer = (id: string) => {
    pause();
    setSelected((before) => before?.id === id ? before : { id, at: null });
  };
  const selectKeyframe = (id: string, at: number | null) => setSelected({ id, at });
  const seekScene = (frame: number) => { pause(); seek(frame); };
  const commitLayer = (next: SceneLayer) => {
    pause();
    edits.commitLayers(scene.layers.map((candidate) => candidate.id === next.id ? next : candidate));
  };
  const addLayer = (kind: 'image' | 'shape' | 'text') => {
    if (!canAdd || (kind === 'image' && !imageAsset)) return;
    pause();
    const tick = Math.min(SCENE_TICKS - 1, Math.round((Math.min(playhead.frame, clip.dur - 1) / clip.dur) * SCENE_TICKS));
    const next = makeSceneLayer(scene, kind, tick, imageAsset);
    selectLayer(next.id);
    edits.commitLayers([...scene.layers, next]);
  };
  const handleKeys = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, button, [contenteditable]') || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === ' ') { event.preventDefault(); playhead.togglePlay(); }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault(); playhead.stepFrames(event.key === 'ArrowLeft' ? -1 : 1);
    }
  };
  const frame = Math.min(playhead.frame, clip.dur - 1);

  return (
    <section ref={sectionRef} tabIndex={-1} aria-label="Scene editor" data-testid="scene-editor" onKeyDown={handleKeys}
      className="absolute inset-0 z-10 flex min-h-0 flex-col bg-canvas-floor outline-none">
      <header style={HEADER_GRID} className="grid h-10 shrink-0 items-center gap-2 border-b border-border bg-canvas-panel px-3">
        <nav aria-label="Timeline location" className="flex min-w-0 items-center gap-1">
          <button type="button" onClick={onBack} disabled={edits.pending} className={BACK_BUTTON}>
            <Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" /> Main timeline
          </button>
          <span aria-hidden="true" className="mx-0.5 flex shrink-0 text-muted-foreground/65">
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
          <h2 className="truncate type-caption font-semibold text-foreground">{clip.name || 'Scene'}</h2>
        </nav>
        <PlaybackControls scene playing={playhead.playing} onTogglePlay={playhead.togglePlay} onStepFrames={playhead.stepFrames} />
        <div className="min-w-0 truncate text-right type-micro tabular-nums text-muted-foreground">
          <output aria-label="Scene time" className="font-medium text-foreground">{formatTimecode(playhead.frame, fps)}</output>
          <span aria-hidden className="ml-1.5 text-muted-foreground/80">/ {formatTimecode(clip.dur, fps)}</span>
        </div>
      </header>
      <div style={BODY_GRID} className="grid min-h-0 flex-1 grid-rows-1 overflow-hidden">
        <div className="min-h-0 min-w-0 overflow-hidden p-3">
          <div style={{ containerType: 'size' }} className="flex h-full w-full items-center justify-center">
            <div style={{ width: fitViewerWidthCss(width, height), aspectRatio: `${width} / ${height}` }}>
              <SceneStage scene={scene} frame={frame} durationF={clip.dur} selectedLayerId={layer?.id ?? null} editable={canEdit}
                onSelect={selectLayer} onCommitLayer={commitLayer}>
                <PlayerSurface html={html} planHash={planHash} playing={playhead.playing} frame={frame} fps={fps} muted
                  preparingPreview={preparingPreview} retryMotionPreview={retryMotionPreview}
                  onPlayerSeconds={playhead.syncFromPlayerSeconds} onPlayerEnded={pause} />
              </SceneStage>
            </div>
          </div>
        </div>
        <div key={layer?.id ?? 'none'} className="quiet-scrollbar min-h-0 min-w-0 overflow-y-auto overscroll-contain border-l border-border bg-canvas-panel">
          <SceneLayerInspector scene={scene} layer={layer} frame={frame} durationF={clip.dur} fps={fps} selectedKeyframeAt={selectedKeyframeAt}
            editable={canEdit} params={clip.params} paramDefs={clip.paramDefs}
            onSelectKeyframe={selectKeyframe} onCommitLayer={commitLayer} onCommitParam={edits.commitParam}
            onRemoveLayer={(id) => { pause(); edits.commitLayers(scene.layers.filter((candidate) => candidate.id !== id)); }} />
        </div>
      </div>
      <div style={{ height: '36%' }} className="flex min-h-32 shrink-0 flex-col border-t border-border-strong bg-canvas-panel">
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-1">
          <button type="button" disabled={!canAdd} className={BUTTON} onClick={() => addLayer('text')}>
            <Icon icon={TextLayerGlyph} size="xsm" color="inherit" /> Text
          </button>
          <button type="button" disabled={!canAdd} className={BUTTON} onClick={() => addLayer('shape')}>
            <Icon icon={ShapeGlyph} size="xsm" color="inherit" /> Shape
          </button>
          {images.length > 0 && (
            <div className="flex min-w-0 items-center gap-1">
              <div className="relative flex min-w-0 items-center">
                <select aria-label="Scene image" value={image} onChange={(event) => setImage(event.currentTarget.value)}
                  className="h-6 max-w-36 appearance-none rounded-compact-control border border-border bg-control pr-6 pl-2 type-micro text-foreground transition-colors duration-(--duration-fast) hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <option value="">Choose image</option>
                  {images.map((asset) => <option key={asset.hash} value={asset.hash}>{asset.name}</option>)}
                </select>
                <span aria-hidden="true" className="pointer-events-none absolute right-1.5 flex text-muted-foreground">
                  <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                </span>
              </div>
              <IconAction size="compact" label="Add image layer" icon={AddImageGlyph}
                disabled={!canAdd || !imageAsset} onClick={() => addLayer('image')} />
            </div>
          )}
          {edits.pending && <LoadingIndicator label="Saving…" size="sm" className="ml-auto type-micro text-muted-foreground" />}
        </div>
        {(edits.error || previewError) && <ErrorNotice title={(edits.error || previewError)!} />}
        <SceneLayerTimeline scene={scene} frame={frame} durationF={clip.dur} fps={fps} selectedLayerId={layer?.id ?? null}
          selectedKeyframeAt={selectedKeyframeAt} editable={canEdit} onSelect={selectLayer} onSelectKeyframe={selectKeyframe}
          onSeek={seekScene} onCommitLayer={commitLayer} />
      </div>
    </section>
  );
}
