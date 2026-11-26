import { useId, useMemo } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { MotionClip } from 'exec-video/model';
import { FeedbackGlyph, OpenSceneGlyph } from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { buildAskAgentMotionPrompt, extractProjectBrand, extractProjectFontFamilies } from '../model/motion-prompt.js';
import { useDebouncedMotionParams } from '../runtime/useDebouncedMotionParams.js';
import { MotionParamField } from './MotionParamField.js';

export interface MotionInspectorProps {
  readonly clip: MotionClip;
  readonly project?: ProjectDoc | null | undefined;
  readonly editor?: Editor | null | undefined;
  readonly assets?: readonly TimelineAssetItem[] | undefined;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onOpenScene?: ((clip: MotionClip) => void) | undefined;
  readonly onCompose?: ((prompt: string) => void) | undefined;
}

export function MotionInspector({
  clip,
  project = null,
  editor = null,
  assets = [],
  onDispatchOps,
  onCompose,
  onOpenScene,
}: MotionInspectorProps) {
  const { values, setParamValue, flushNow, cancelNow } = useDebouncedMotionParams(clip, onDispatchOps);
  const brand = useMemo(() => extractProjectBrand(project, editor), [project, editor]);
  const fontFamilies = useMemo(() => extractProjectFontFamilies(project, editor), [project, editor]);
  const imageAssets = useMemo(() => assets.filter((a) => a.mediaKind === 'image'), [assets]);
  const fieldId = useId();
  const definitions = clip.scene && clip.blockId === 'agent-relay' ? clip.paramDefs.filter(({ key }) => key !== 'phase') : clip.paramDefs;

  return (
    <div
      data-testid="timeline-motion-inspector"
      onBlurCapture={() => flushNow()}
      onKeyDownCapture={(ev) => { if (ev.key === 'Escape') cancelNow(); }}
      className="flex flex-col gap-3 p-3 type-caption"
    >
      {clip.scene && onOpenScene && (
        <button
          type="button"
          onClick={() => onOpenScene(clip)}
          className="inline-flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-sm border border-border bg-card px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>Open scene</span>
          <span aria-hidden="true" className="inline-flex text-muted-foreground">
            <Icon icon={OpenSceneGlyph} size="xsm" color="inherit" />
          </span>
        </button>
      )}
      {definitions.length === 0 ? (!clip.scene && <p className="text-muted-foreground">This clip has no editable properties.</p>) : (
        <section aria-labelledby={`${fieldId}-title`} className="flex flex-col gap-2.5">
          <h3 id={`${fieldId}-title`} className="font-semibold text-foreground">Properties</h3>
          {definitions.map((def) => {
            const id = `${fieldId}-${def.key}`;
            const row = def.type === 'bool' || def.type === 'enum' || def.type === 'number';
            return (
              <div
                key={def.key}
                data-motion-param-row={def.key}
                className={`grid gap-1 ${row ? 'grid-cols-2 items-center gap-x-2' : ''}`}
              >
                <label htmlFor={id} className="min-w-0 break-words text-muted-foreground">{def.label}</label>
                <MotionParamField
                  id={id}
                  def={def}
                  value={values[def.key]}
                  imageAssets={imageAssets}
                  brandColors={brand.colors ?? {}}
                  fontFamilies={fontFamilies}
                  onChange={setParamValue}
                />
              </div>
            );
          })}
        </section>
      )}

      {onCompose && (
        <div className="border-t border-border pt-3">
          <button
            type="button"
            aria-label="Ask agent to change this"
            onClick={() => onCompose(buildAskAgentMotionPrompt(clip))}
            className="inline-flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-sm border border-border bg-card px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span aria-hidden="true" className="inline-flex text-muted-foreground">
              <Icon icon={FeedbackGlyph} size="xsm" color="inherit" />
            </span>
            <span>Ask agent to change this</span>
          </button>
        </div>
      )}
    </div>
  );
}
