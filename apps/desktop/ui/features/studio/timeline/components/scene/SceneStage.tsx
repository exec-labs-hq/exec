import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { sampleScenePose, type MotionScene, type SceneLayer } from 'exec-video/model';
import { fitViewerWidthCss } from '../../model/layout.js';
import { moveSceneLayer, sceneTick } from '../../model/scene-edit.js';
import { useScenePointerEdit } from '../../runtime/useScenePointerEdit.js';

interface SceneStageProps {
  readonly scene: MotionScene;
  readonly frame: number;
  readonly durationF: number;
  readonly selectedLayerId: string | null;
  readonly editable: boolean;
  readonly onSelect: (id: string) => void;
  readonly onCommitLayer: (layer: SceneLayer) => void;
  readonly children: ReactNode;
}

const ARROWS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as const;

export function SceneStage({
  scene, frame, durationF, selectedLayerId, editable, onSelect, onCommitLayer, children,
}: SceneStageProps) {
  const overlay = useRef<HTMLDivElement>(null);
  const drag = useScenePointerEdit<SceneLayer>(editable);
  const tick = sceneTick(Math.min(frame, durationF - 1), durationF);
  const nudge = (event: KeyboardEvent<HTMLButtonElement>, layer: SceneLayer) => {
    const delta = ARROWS[event.key as keyof typeof ARROWS];
    if (!editable || !delta) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 10 : 1;
    onSelect(layer.id);
    const next = moveSceneLayer(layer, delta[0] * step, delta[1] * step);
    if (next !== layer) onCommitLayer(next);
  };

  return (
    <div className="relative size-full overflow-hidden" style={{ containerType: 'size' }}>
      <div className="absolute inset-0">{children}</div>
      <div
        ref={overlay}
        aria-label="Scene stage"
        role="group"
        className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 overflow-hidden"
        style={{ width: fitViewerWidthCss(scene.width, scene.height), aspectRatio: `${scene.width} / ${scene.height}` }}
      >
        {scene.layers.map((layer) => {
          const active = drag.preview?.id === layer.id ? drag.preview : layer;
          const pose = sampleScenePose(active, tick);
          if (tick < layer.start || tick >= layer.end || pose.opacity < 0.01) return null;
          const selected = selectedLayerId === layer.id;
          return (
            <button
              key={layer.id}
              type="button"
              aria-label={`Select ${layer.name} on stage`}
              aria-pressed={selected}
              className={`pointer-events-auto absolute min-h-6 min-w-6 touch-none border outline-none transition-colors duration-(--duration-fast) hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring ${selected ? 'border-primary ring-1 ring-inset ring-primary/40' : 'border-transparent'} ${editable ? 'cursor-move' : 'cursor-pointer'}`}
              style={{
                left: `${(active.x + pose.x) * 100 / scene.width}%`,
                top: `${(active.y + pose.y) * 100 / scene.height}%`,
                width: `${active.width * 100 / scene.width}%`,
                height: `${active.height * 100 / scene.height}%`,
                transform: `rotate(${pose.rotation}deg) scale(${pose.scale})`,
                transformOrigin: active.origin === 'top-left' ? 'top left' : 'center',
              }}
              onClick={(event) => { if (event.detail === 0) onSelect(layer.id); }}
              onKeyDown={(event) => nudge(event, layer)}
              onPointerDown={(event) => {
                if (event.button !== 0 || !event.isPrimary) return;
                onSelect(layer.id);
                const box = overlay.current?.getBoundingClientRect();
                if (!box?.width || !box.height) return;
                drag.start(event, (dx, dy) => moveSceneLayer(layer, dx * scene.width / box.width, dy * scene.height / box.height), (next) => {
                  if (next !== layer) onCommitLayer(next);
                });
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
