import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { MAX_SCENE_KEYS, SCENE_EASES, SCENE_TICKS, sampleScenePose, type Fps, type SceneKeyframe, type SceneLayer } from 'exec-video/model';
import { AddKeyframeGlyph, ChevronDownGlyph, ForgetGlyph, KeyframeGlyph } from '../../../../../components/icons/index.js';
import { keyframeTick, layerTick, retimeKeyframe, sceneFrame, sceneTick, setSceneKeyframe } from '../../model/scene-edit.js';
import { formatTimecode } from '../../model/time-format.js';
import { INSPECTOR_FIELD } from '../inspector-classes.js';
import { SceneNumberField } from './SceneField.js';

interface SceneKeyframeInspectorProps {
  readonly layer: SceneLayer;
  readonly frame: number;
  readonly durationF: number;
  readonly fps: Fps;
  readonly selectedKeyframeAt: number | null;
  readonly editable: boolean;
  readonly onSelectKeyframe: (id: string, at: number) => void;
  readonly onCommitLayer: (layer: SceneLayer) => void;
}

const EASE_LABELS: Record<SceneKeyframe['ease'], string> = {
  linear: 'Linear', 'ease-in': 'Ease in', 'ease-out': 'Ease out', 'ease-in-out': 'Ease in and out',
};
const VALUE_FIELDS = [
  { key: 'x', label: 'X offset', min: -16384, max: 16384, step: 1 },
  { key: 'y', label: 'Y offset', min: -16384, max: 16384, step: 1 },
  { key: 'scale', label: 'Scale', min: 0.01, max: 20, step: 0.01 },
  { key: 'rotation', label: 'Rotation (°)', min: -3600, max: 3600, step: 1 },
  { key: 'opacity', label: 'Opacity (%)', min: 0, max: 100, step: 1 },
] as const;

export function SceneKeyframeInspector({
  layer, frame, durationF, fps, selectedKeyframeAt, editable, onSelectKeyframe, onCommitLayer,
}: SceneKeyframeInspectorProps) {
  const tick = sceneTick(frame, durationF);
  const atPlayhead = layerTick(layer, tick);
  const existingAtPlayhead = layer.keyframes.find((item) => item.at === atPlayhead);
  const selected = layer.keyframes.find((item) => item.at === selectedKeyframeAt);
  const draft: SceneKeyframe = selected ?? existingAtPlayhead ?? { ...sampleScenePose(layer, tick), at: atPlayhead, ease: 'linear' };
  const atTime = keyframeTick(layer, draft.at);
  const canAdd = tick >= layer.start && tick < layer.end && layer.keyframes.length < MAX_SCENE_KEYS;
  const keyFrame = sceneFrame(atTime, durationF);
  const choose = (at: number) => onSelectKeyframe(layer.id, at);
  const apply = (point: SceneKeyframe) => {
    onCommitLayer(setSceneKeyframe(layer, point));
    choose(point.at);
  };

  return (
    <section className="grid gap-2.5 border-t border-border px-3 py-3">
      <div className="flex min-w-0 items-center justify-between gap-1">
        <h4 className="flex min-w-0 items-center gap-1.5 type-caption font-medium text-foreground">
          <span aria-hidden="true" className="flex shrink-0 text-primary">
            <Icon icon={KeyframeGlyph} size="xsm" color="inherit" />
          </span>
          <span className="truncate">Keyframes</span>
        </h4>
        <Button
          label="Add keyframe"
          variant="secondary"
          size="sm"
          icon={<Icon icon={AddKeyframeGlyph} size="xsm" color="inherit" />}
          isDisabled={!editable || !canAdd || Boolean(existingAtPlayhead)}
          onClick={() => apply({ ...sampleScenePose(layer, tick), at: atPlayhead, ease: 'linear' })}
        />
      </div>
      <p className="type-micro text-muted-foreground tabular-nums">
        {selected || existingAtPlayhead ? 'Keyframe' : 'Transform at playhead'} - {formatTimecode(keyFrame, fps)}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {VALUE_FIELDS.map(({ key, ...field }) => (
          <SceneNumberField
            key={key}
            {...field}
            value={Math.round(draft[key] * (key === 'opacity' ? 10000 : 100)) / 100}
            disabled={!editable || (!selected && !existingAtPlayhead && !canAdd)}
            onCommit={(value) => apply({ ...draft, [key]: key === 'opacity' ? value / 100 : value })}
          />
        ))}
        <label className="grid min-w-0 gap-1">
          <span className="type-micro text-muted-foreground">Easing</span>
          <span className="relative flex items-center">
            <select
              disabled={!editable || draft.at === 0 || (!selected && !existingAtPlayhead && !canAdd)}
              className={`${INSPECTOR_FIELD} h-7 w-full appearance-none pr-6 type-caption focus-visible:ring-2 focus-visible:ring-ring`}
              value={draft.ease}
              onChange={(event) => apply({ ...draft, ease: event.currentTarget.value as SceneKeyframe['ease'] })}
            >
              {SCENE_EASES.map((ease) => <option key={ease} value={ease}>{EASE_LABELS[ease]}</option>)}
            </select>
            <span aria-hidden="true" className="pointer-events-none absolute right-2 flex text-muted-foreground">
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </span>
        </label>
      </div>
      {selected && selected.at > 0 && (
        <div className="grid grid-cols-2 items-end gap-2">
          <SceneNumberField
            label="Keyframe frame" min={sceneFrame(layer.start, durationF)} max={sceneFrame(layer.end, durationF)}
            value={keyFrame} disabled={!editable}
            onCommit={(value) => {
              const next = retimeKeyframe(layer, selected.at, Math.round(value) * SCENE_TICKS / durationF);
              if (next.layer !== layer) onCommitLayer(next.layer);
              choose(next.at);
            }}
          />
          <Button
            label="Remove"
            aria-label="Remove keyframe"
            variant="ghost"
            size="sm"
            className="justify-self-end"
            icon={<Icon icon={ForgetGlyph} size="xsm" color="inherit" />}
            isDisabled={!editable}
            onClick={() => { onCommitLayer({ ...layer, keyframes: layer.keyframes.filter((point) => point.at !== selected.at) }); choose(0); }}
          />
        </div>
      )}
    </section>
  );
}
