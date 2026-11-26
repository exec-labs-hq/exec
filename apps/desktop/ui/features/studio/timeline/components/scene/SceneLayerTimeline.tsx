import type { CSSProperties } from 'react';
import type { Fps, MotionScene, SceneLayer } from 'exec-video/model';
import { scenePercent, sceneTick } from '../../model/scene-edit.js';
import { formatTimecode } from '../../model/time-format.js';
import { SceneLayerRow } from './SceneLayerRow.js';

export interface SceneLayerTimelineProps {
  readonly scene: MotionScene;
  readonly frame: number;
  readonly durationF: number;
  readonly fps: Fps;
  readonly selectedLayerId: string | null;
  readonly selectedKeyframeAt: number | null;
  readonly editable: boolean;
  readonly onSelect: (id: string) => void;
  readonly onSelectKeyframe: (id: string, at: number) => void;
  readonly onSeek: (frame: number) => void;
  readonly onCommitLayer: (layer: SceneLayer) => void;
}

const COLUMNS = { '--scene-timeline-columns': 'minmax(8rem,10rem) minmax(18rem,1fr)' } as CSSProperties;
const GRID_COLUMNS = { gridTemplateColumns: 'var(--scene-timeline-columns)' } as CSSProperties;

export function SceneLayerTimeline({
  scene, frame, durationF, fps, selectedLayerId, selectedKeyframeAt, editable,
  onSelect, onSelectKeyframe, onSeek, onCommitLayer,
}: SceneLayerTimelineProps) {
  const playhead = scenePercent(sceneTick(frame, durationF));
  const labels = [...new Set([0, 0.25, 0.5, 0.75, 1].map((ratio) => Math.round(ratio * durationF)))];
  return (
    <section aria-label="Scene timeline" className="quiet-scrollbar min-h-0 flex-1 overflow-auto overscroll-contain bg-canvas-floor" style={COLUMNS}>
      <div className="w-full min-w-120">
        <div style={GRID_COLUMNS} className="sticky top-0 z-30 grid h-7 border-b border-border bg-canvas-panel text-muted-foreground">
          <span className="sticky left-0 z-10 flex items-center border-r border-border bg-canvas-panel px-3 type-micro font-semibold">Layers</span>
          <div className="relative select-none outline-none">
            {labels.map((value) => (
              <span
                key={value} aria-hidden
                className={`pointer-events-none absolute top-1 type-micro tabular-nums ${value === 0 ? 'pl-1' : value === durationF ? '-translate-x-full pr-1' : '-translate-x-1/2'}`}
                style={{ left: scenePercent(sceneTick(value, durationF)) }}
              >
                {formatTimecode(value, fps)}
              </span>
            ))}
            <input
              type="range" min={0} max={Math.max(0, durationF - 1)} value={Math.min(frame, Math.max(0, durationF - 1))}
              aria-label="Scene playhead" aria-valuetext={formatTimecode(frame, fps)}
              className="peer absolute inset-0 z-10 m-0 size-full cursor-ew-resize opacity-0"
              onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
            />
            <div aria-hidden className="pointer-events-none absolute inset-y-0 z-20 w-px bg-primary peer-focus-visible:[&>span]:ring-2 peer-focus-visible:[&>span]:ring-ring peer-focus-visible:[&>span]:ring-offset-1 peer-focus-visible:[&>span]:ring-offset-canvas-panel" style={{ left: playhead }}>
              <span className="absolute bottom-0.5 size-2 -translate-x-1/2 rotate-45 bg-primary transition-shadow duration-(--duration-fast)" />
            </div>
          </div>
        </div>
        {scene.layers.length === 0 ? (
          <p className="p-3 type-caption text-muted-foreground">Add a layer to start building this scene.</p>
        ) : (
          <div className="divide-rows">
            {scene.layers.map((layer) => (
              <SceneLayerRow
                key={layer.id} layer={layer} selected={selectedLayerId === layer.id}
                selectedKeyframeAt={selectedLayerId === layer.id ? selectedKeyframeAt : null}
                durationF={durationF} fps={fps} playhead={playhead} editable={editable}
                onSelect={onSelect} onSelectKeyframe={onSelectKeyframe} onSeek={onSeek} onCommitLayer={onCommitLayer}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
