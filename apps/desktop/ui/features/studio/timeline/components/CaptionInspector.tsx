import type { CaptionClip, CaptionPosition, CaptionStyle } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { CaptionWordTable } from './CaptionWordTable.js';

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
  const controlClass =
    'h-6 rounded-compact-control border border-border bg-control px-1.5 type-micro text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';

  return (
    <div data-testid="caption-inspector" className="flex flex-col gap-3 p-3 type-micro text-foreground">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{clip.name ?? 'Captions'}</span>
        <span className="shrink-0 text-muted-foreground">{clip.words.length} words</span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Style</span>
          <select
            aria-label="Caption style"
            value={clip.style}
            onChange={(ev) =>
              onDispatchOps([
                { op: 'set', id: clip.id, patch: { style: ev.target.value as CaptionStyle } },
              ])
            }
            className={controlClass}
          >
            {STYLES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">Position</span>
          <select
            aria-label="Caption position"
            value={clip.position}
            onChange={(ev) =>
              onDispatchOps([
                { op: 'set', id: clip.id, patch: { position: ev.target.value as CaptionPosition } },
              ])
            }
            className={controlClass}
          >
            {POSITIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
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

      <div className="flex flex-col gap-1.5 border-t border-border pt-2">
        <span className="font-medium text-muted-foreground">Words</span>
        <CaptionWordTable clip={clip} onDispatchOps={onDispatchOps} />
      </div>
    </div>
  );
}
