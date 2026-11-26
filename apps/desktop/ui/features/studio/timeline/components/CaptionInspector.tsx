import { Icon } from '@astryxdesign/core/Icon';
import type { CaptionClip, CaptionPosition, CaptionStyle } from 'exec-video/model';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { CaptionWordTable } from './CaptionWordTable.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';

export interface CaptionInspectorProps {
  readonly clip: CaptionClip;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

const STYLES: readonly { value: CaptionStyle; label: string }[] = [
  { value: 'pop', label: 'Pop' },
  { value: 'karaoke', label: 'Karaoke' },
  { value: 'lines', label: 'Lines' },
  { value: 'minimal', label: 'Minimal' },
];

const POSITIONS: readonly { value: CaptionPosition; label: string }[] = [
  { value: 'top', label: 'Top' },
  { value: 'center', label: 'Center' },
  { value: 'bottom', label: 'Bottom' },
];

export function CaptionInspector({ clip, onDispatchOps }: CaptionInspectorProps) {
  const controlClass = `${INSPECTOR_FIELD} h-7`;

  return (
    <div data-testid="caption-inspector" className="flex flex-col gap-2.5 p-3 type-caption text-foreground">
      <h3 className="font-semibold">Appearance</h3>

      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Style</span>
          <span className="relative inline-flex">
            <select
              aria-label="Caption style"
              value={clip.style}
              onChange={(ev) =>
                onDispatchOps([
                  { op: 'set', id: clip.id, patch: { style: ev.target.value as CaptionStyle } },
                ])
              }
              className={`${controlClass} w-full appearance-none pr-6`}
            >
              {STYLES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground">
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </span>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Position</span>
          <span className="relative inline-flex">
            <select
              aria-label="Caption position"
              value={clip.position}
              onChange={(ev) =>
                onDispatchOps([
                  { op: 'set', id: clip.id, patch: { position: ev.target.value as CaptionPosition } },
                ])
              }
              className={`${controlClass} w-full appearance-none pr-6`}
            >
              {POSITIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground">
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </span>
        </label>
      </div>

      <label className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">Scale</span>
        <input
          type="number"
          aria-label="Caption scale"
          min={0.5}
          max={2.5}
          step={0.05}
          value={clip.scale}
          onChange={(ev) => {
            const parsed = Number(ev.target.value);
            if (!Number.isFinite(parsed)) return;
            const clamped = Math.max(0.5, Math.min(2.5, Math.round(parsed * 100) / 100));
            onDispatchOps([{ op: 'set', id: clip.id, patch: { scale: clamped } }]);
          }}
          className={`${controlClass} w-20 text-right tabular-nums`}
        />
      </label>

      <div className="flex flex-col gap-2 border-t border-border pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">Words</h3>
          <span className="inline-flex min-w-4 items-center justify-center rounded-pill bg-muted px-1.5 py-0.5 type-micro text-muted-foreground tabular-nums">
            {clip.words.length}
          </span>
        </div>
        <CaptionWordTable clip={clip} onDispatchOps={onDispatchOps} />
      </div>
    </div>
  );
}
