import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { SCENE_TICKS, type SceneLayer } from 'exec-video/model';
import { ImageFileGlyph, SceneElementGlyph, ShapeGlyph, TextLayerGlyph } from '../../../../../components/icons/index.js';
import {
  changeLayerTime, keyframeTick, retimeKeyframe, sceneFrame, scenePercent, sceneTick,
} from '../../model/scene-edit.js';
import { formatTimecode } from '../../model/time-format.js';
import { useScenePointerEdit } from '../../runtime/useScenePointerEdit.js';
import type { SceneLayerTimelineProps } from './SceneLayerTimeline.js';

type TimingEdge = 'move' | 'start' | 'end';
type RowProps = Pick<SceneLayerTimelineProps, 'durationF' | 'fps' | 'editable' | 'onSelect' | 'onSelectKeyframe' | 'onSeek' | 'onCommitLayer'> & {
  readonly layer: SceneLayer;
  readonly selected: boolean;
  readonly selectedKeyframeAt: number | null;
  readonly playhead: string;
};

const ICONS: Record<SceneLayer['kind'], IconType> = {
  element: SceneElementGlyph, text: TextLayerGlyph, shape: ShapeGlyph, image: ImageFileGlyph,
};
const GRID_COLUMNS = { gridTemplateColumns: 'var(--scene-timeline-columns)' } as CSSProperties;
const GRID = { backgroundImage: 'linear-gradient(to right, var(--border) 1px, transparent 1px)', backgroundSize: '25% 100%' };
const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring';

export function SceneLayerRow({
  layer, durationF, fps, editable, selected, selectedKeyframeAt, playhead,
  onSelect, onSelectKeyframe, onSeek, onCommitLayer,
}: RowProps) {
  const laneRef = useRef<HTMLDivElement>(null);
  const drag = useScenePointerEdit<{ layer: SceneLayer; at?: number }>(editable);
  const shown = drag.preview?.layer ?? layer;
  const glyph = layer.kind === 'element' && (layer.anchor === 'headline' || layer.anchor === 'subtitle') ? TextLayerGlyph : ICONS[layer.kind];

  const pointFrame = (target: SceneLayer, at: number) => sceneFrame(keyframeTick(target, at), durationF);
  const selectPoint = (target: SceneLayer, at: number) => {
    onSelectKeyframe(target.id, at);
    onSeek(pointFrame(target, at));
  };
  const commit = ({ layer: next, at }: { layer: SceneLayer; at?: number }) => {
    if (next.start !== layer.start || next.end !== layer.end || next.keyframes !== layer.keyframes) onCommitLayer(next);
    if (at !== undefined) selectPoint(next, at);
  };
  const moveByKey = (event: KeyboardEvent<HTMLButtonElement>, edge: TimingEdge) => {
    if (!editable || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(layer.id);
    const delta = Math.max(1, sceneTick(event.shiftKey ? 5 : 1, durationF));
    commit({ layer: changeLayerTime(layer, edge, event.key === 'ArrowRight' ? delta : -delta, durationF) });
  };
  const moveByPointer = (event: PointerEvent<HTMLButtonElement>, edge: TimingEdge) => {
    if (event.button !== 0 || !event.isPrimary) return;
    onSelect(layer.id);
    const width = laneRef.current?.getBoundingClientRect().width;
    if (!width) return;
    drag.start(event, (dx) => ({ layer: changeLayerTime(layer, edge, Math.round(dx * SCENE_TICKS / width), durationF) }), commit);
  };
  const dragPoint = (event: PointerEvent<HTMLButtonElement>, at: number) => {
    if (event.button !== 0 || !event.isPrimary) return;
    selectPoint(layer, at);
    const width = laneRef.current?.getBoundingClientRect().width;
    if (!width || at === 0) return;
    drag.start(event, (dx) => retimeKeyframe(layer, at, keyframeTick(layer, at) + dx * SCENE_TICKS / width), commit);
  };
  const nudgePoint = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    if (!editable || at === 0 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = Math.max(1, sceneTick(event.shiftKey ? 5 : 1, durationF));
    commit(retimeKeyframe(layer, at, keyframeTick(layer, at) + (event.key === 'ArrowRight' ? delta : -delta)));
  };

  return (
    <div style={GRID_COLUMNS} className="group/row grid">
      <button
        type="button" aria-pressed={selected}
        onClick={() => onSelect(layer.id)}
        className={`sticky left-0 z-10 flex min-w-0 items-center gap-2 border-r border-border px-2.5 text-left type-caption transition-colors duration-(--duration-fast) ${selected ? 'bg-accent font-medium text-foreground' : 'bg-canvas-panel text-muted-foreground interactive-surface hover:text-foreground'} ${FOCUS}`}
      >
        <span aria-hidden="true" className={`flex shrink-0 ${selected ? 'text-primary' : 'text-muted-foreground/80'}`}>
          <Icon icon={glyph} size="xsm" color="inherit" />
        </span>
        <span className="truncate">{layer.name}</span>
      </button>
      <div ref={laneRef} style={GRID} className={`relative h-12 min-w-0 ${selected ? 'bg-primary/5' : ''}`}>
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-20 w-px bg-primary/80" style={{ left: playhead }} />
        <div
          className={`group absolute top-1 h-6 rounded-compact-control border transition-colors duration-(--duration-fast) ${selected ? 'border-primary/65 bg-primary/25' : 'border-border-strong bg-control group-hover/row:bg-accent'}`}
          style={{ left: scenePercent(shown.start), width: scenePercent(shown.end - shown.start), minWidth: 24 }}
        >
          <Tooltip
            content={`${layer.name} - ${formatTimecode(sceneFrame(shown.start, durationF), fps)} to ${formatTimecode(sceneFrame(shown.end, durationF), fps)}`}
            hasHoverIndication={false}
          >
            <button
              type="button" aria-label={`Move ${layer.name}`} aria-pressed={selected}
              className={`absolute inset-0 min-w-6 touch-none rounded-compact-control ${FOCUS} ${editable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
              onPointerDown={(event) => moveByPointer(event, 'move')}
              onClick={(event) => { if (event.detail === 0) onSelect(layer.id); }}
              onKeyDown={(event) => moveByKey(event, 'move')}
            />
          </Tooltip>
          {editable && (['start', 'end'] as const).map((edge) => (
            <button
              key={edge} type="button" aria-label={`Trim ${edge} of ${layer.name}`}
              className={`absolute inset-y-0 w-6 max-w-1/3 cursor-ew-resize touch-none rounded-compact-control opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-primary/25 focus-visible:bg-primary/25 focus-visible:opacity-100 ${FOCUS} ${edge === 'start' ? 'left-0' : 'right-0'}`}
              onPointerDown={(event) => moveByPointer(event, edge)}
              onClick={(event) => { if (event.detail === 0) onSelect(layer.id); }}
              onKeyDown={(event) => moveByKey(event, edge)}
            >
              <span aria-hidden="true" className="mx-auto block h-3 w-px bg-foreground/75" />
            </button>
          ))}
        </div>
        {shown.keyframes.map(({ at }, index) => {
          const active = (drag.preview?.at ?? selectedKeyframeAt) === at;
          const label = `${layer.name} keyframe at ${formatTimecode(pointFrame(shown, at), fps)}`;
          return (
            <Tooltip key={layer.keyframes[index]?.at ?? at} content={label} hasHoverIndication={false}>
              <button
                type="button" aria-label={label} aria-pressed={active}
                className={`group absolute top-6 grid size-6 -translate-x-1/2 touch-none place-items-center rounded-compact-control ${active ? 'z-20' : 'z-10'} ${editable && at !== 0 ? 'cursor-ew-resize' : 'cursor-pointer'} ${FOCUS}`}
                style={{ left: `clamp(12px, ${scenePercent(keyframeTick(shown, at))}, calc(100% - 12px))` }}
                onPointerDown={(event) => dragPoint(event, at)}
                onClick={(event) => { if (event.detail === 0) selectPoint(layer, at); }}
                onKeyDown={(event) => nudgePoint(event, at)}
              >
                <span aria-hidden="true" className={`size-1.5 rotate-45 border ${active ? 'border-primary bg-primary' : 'border-muted-foreground/80 bg-canvas-floor group-hover:border-primary'}`} />
              </button>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
}
