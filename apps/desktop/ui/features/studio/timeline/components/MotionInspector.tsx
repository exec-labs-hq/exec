import { useMemo } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { MotionClip } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { buildAskAgentMotionPrompt, extractProjectBrand, extractProjectFontFamilies } from '../model/motion-prompt.js';
import { useDebouncedMotionParams } from '../runtime/useDebouncedMotionParams.js';
import { defaultClipLabel } from './ClipView.js';
import { MotionParamField } from './MotionParamField.js';

export interface MotionInspectorProps {
  readonly clip: MotionClip;
  readonly project?: ProjectDoc | null | undefined;
  readonly editor?: Editor | null | undefined;
  readonly assets?: readonly TimelineAssetItem[] | undefined;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onCompose?: ((prompt: string) => void) | undefined;
}

export function MotionInspector({
  clip,
  project = null,
  editor = null,
  assets = [],
  onDispatchOps,
  onCompose,
}: MotionInspectorProps) {
  const { values, setParamValue } = useDebouncedMotionParams(clip, onDispatchOps);
  const brand = useMemo(() => extractProjectBrand(project, editor), [project, editor]);
  const fontFamilies = useMemo(() => extractProjectFontFamilies(project, editor), [project, editor]);
  const imageAssets = useMemo(() => assets.filter((a) => a.mediaKind === 'image'), [assets]);

  return (
    <div data-testid="timeline-motion-inspector" className="flex flex-col gap-2 p-2.5 type-micro text-foreground">
      <div className="flex items-center justify-between gap-1.5 border-b border-border pb-1.5">
        <span className="truncate font-medium">{defaultClipLabel(clip)}</span>
        <span className="shrink-0 rounded-compact-control bg-muted px-1.5 py-0.5 text-muted-foreground">
          {clip.blockId ?? 'Custom'}
        </span>
      </div>

      {clip.paramDefs.length === 0 ? (
        <p className="text-muted-foreground">No editable parameters declared.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {clip.paramDefs.map((def) => (
            <label key={def.key} data-motion-param-row={def.key} className="flex flex-col gap-0.5">
              <span className="text-muted-foreground">{def.label}</span>
              <MotionParamField
                def={def}
                value={values[def.key]}
                imageAssets={imageAssets}
                brandColors={brand.colors ?? {}}
                fontFamilies={fontFamilies}
                onChange={setParamValue}
              />
            </label>
          ))}
        </div>
      )}

      <div className="border-t border-border pt-2">
        <button
          type="button"
          aria-label="Ask agent to change this"
          onClick={() => onCompose?.(buildAskAgentMotionPrompt(clip))}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-sm border border-border bg-control px-2 py-1 type-micro font-medium text-foreground transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
        >
          <MessageSquarePlus size={12} />
          <span>Ask agent to change this</span>
        </button>
      </div>
    </div>
  );
}
