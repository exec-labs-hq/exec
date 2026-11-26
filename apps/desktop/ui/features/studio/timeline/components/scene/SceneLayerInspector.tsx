import { Icon, type IconType } from '@astryxdesign/core/Icon';
import type { Fps, MotionScene, ParamDef, ParamValue, SceneLayer } from 'exec-video/model';
import { IconAction } from '../../../../../components/IconAction.js';
import {
  ForgetGlyph, ImageFileGlyph, SceneElementGlyph, ShapeGlyph, TextLayerGlyph,
} from '../../../../../components/icons/index.js';
import { changeLayerTime, sceneFrame, sceneTick } from '../../model/scene-edit.js';
import { formatTimecode } from '../../model/time-format.js';
import { SceneField, SceneNumberField } from './SceneField.js';
import { SceneKeyframeInspector } from './SceneKeyframeInspector.js';

interface SceneLayerInspectorProps {
  readonly scene: MotionScene;
  readonly layer: SceneLayer | null;
  readonly frame: number;
  readonly durationF: number;
  readonly fps: Fps;
  readonly selectedKeyframeAt: number | null;
  readonly editable: boolean;
  readonly params: Readonly<Record<string, ParamValue>>;
  readonly paramDefs: readonly ParamDef[];
  readonly onSelectKeyframe: (id: string, at: number) => void;
  readonly onCommitLayer: (layer: SceneLayer) => void;
  readonly onCommitParam: (key: string, value: ParamValue) => void;
  readonly onRemoveLayer?: ((id: string) => void) | undefined;
}

const KIND_LABEL = { element: 'Template layer', text: 'Text layer', shape: 'Shape layer', image: 'Image layer' };
const ICON: Record<SceneLayer['kind'], IconType> = {
  element: SceneElementGlyph, text: TextLayerGlyph, shape: ShapeGlyph, image: ImageFileGlyph,
};

export function SceneLayerInspector({
  scene, layer, frame, durationF, fps, selectedKeyframeAt, editable, params, paramDefs,
  onSelectKeyframe, onCommitLayer, onCommitParam, onRemoveLayer,
}: SceneLayerInspectorProps) {
  if (!layer) {
    return (
      <aside aria-label="Layer properties" className="quiet-scrollbar min-h-0 overflow-auto px-3 py-4 type-caption text-muted-foreground">
        {scene.layers.length > 0 && 'Select a layer to edit its properties.'}
      </aside>
    );
  }
  const glyph = ICON[layer.kind];
  const start = sceneFrame(layer.start, durationF);
  const end = sceneFrame(layer.end, durationF);
  const textParams = layer.kind === 'element'
    ? paramDefs.filter((def) => def.type === 'text' && layer.textParams?.includes(def.key))
    : [];
  const trim = (edge: 'start' | 'end', value: number) => {
    const delta = sceneTick(Math.round(value), durationF) - layer[edge];
    const next = changeLayerTime(layer, edge, delta, durationF);
    if (next[edge] !== layer[edge]) onCommitLayer(next);
  };

  return (
    <aside aria-label="Layer properties" className="min-h-0">
      <div className="sticky top-0 z-10 flex min-h-12 items-center gap-2 border-b border-border bg-canvas-panel px-3 py-2">
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-compact-control bg-muted text-muted-foreground">
          <Icon icon={glyph} size="xsm" color="inherit" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate type-caption font-semibold text-foreground">{layer.name}</h3>
          <p className="type-micro text-muted-foreground">{KIND_LABEL[layer.kind]}</p>
        </div>
        {onRemoveLayer && (
          <IconAction
            size="compact"
            tone="danger"
            label={`Remove ${layer.name} layer`}
            icon={ForgetGlyph}
            disabled={!editable}
            onClick={() => onRemoveLayer(layer.id)}
          />
        )}
      </div>

      <fieldset disabled={!editable} className="m-0 grid min-w-0 gap-2 border-0 p-3">
        <SceneField label="Layer name" value={layer.name} maxLength={128} onCommit={(name) => {
          const next = name.trim();
          if (next && next !== layer.name) onCommitLayer({ ...layer, name: next });
        }} />
        {textParams.map((def) => (
          <SceneField
            key={def.key} label={def.label} value={String(params[def.key] ?? def.default)}
            onCommit={(value) => onCommitParam(def.key, value)} maxLength={512}
          />
        ))}
        {layer.kind === 'text' && (
          <SceneField label="Text" value={layer.text} onCommit={(text) => onCommitLayer({ ...layer, text })} maxLength={512} />
        )}
        {(layer.kind === 'text' || layer.kind === 'shape') && (
          <div className="grid grid-cols-2 gap-2">
            <SceneField label={layer.kind === 'text' ? 'Text color' : 'Fill color'} value={layer.color} maxLength={7}
              spellCheck={false}
              onCommit={(color) => {
                if (/^#[0-9a-f]{6}$/i.test(color)) onCommitLayer({ ...layer, color });
              }}
            />
            {layer.kind === 'text' && (
              <SceneNumberField
                label="Font size" min={6} max={512} value={layer.fontSize}
                onCommit={(fontSize) => onCommitLayer({ ...layer, fontSize })}
              />
            )}
          </div>
        )}
        {layer.kind !== 'element' && (
          <div className="grid grid-cols-2 gap-2">
            {(['width', 'height'] as const).map((property) => (
              <SceneNumberField key={property} label={property === 'width' ? 'Width' : 'Height'} min={1} max={8192}
                value={layer[property]} onCommit={(value) => onCommitLayer({ ...layer, [property]: value })} />
            ))}
          </div>
        )}
      </fieldset>

      <section className="grid gap-2 border-t border-border p-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h4 className="type-caption font-medium text-foreground">Timing</h4>
          <span className="type-micro text-muted-foreground tabular-nums">{formatTimecode(end - start, fps)}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <SceneNumberField label="Start frame" min={0} max={Math.max(0, end - 1)} value={start}
            disabled={!editable} onCommit={(value) => trim('start', value)} />
          <SceneNumberField label="End frame" min={Math.min(start + 1, durationF)} max={durationF} value={end}
            disabled={!editable} onCommit={(value) => trim('end', value)} />
        </div>
      </section>

      <SceneKeyframeInspector
        layer={layer} frame={frame} durationF={durationF} fps={fps} selectedKeyframeAt={selectedKeyframeAt}
        editable={editable} onCommitLayer={onCommitLayer} onSelectKeyframe={onSelectKeyframe}
      />
    </aside>
  );
}
