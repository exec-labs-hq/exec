import type { StudioExportState } from '../../../../../platform/tauri/studio/export.js';
import { exportPhaseLabel } from '../../model/export-options.js';

export interface ExportProgressProps {
  readonly state: StudioExportState;
  readonly pct: number;
  readonly onCancel: () => void;
}

export function ExportProgress({ state, pct, onCancel }: ExportProgressProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const label = exportPhaseLabel(state);

  return (
    <div data-testid="export-progress" className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="type-caption font-medium text-foreground">{label}</span>
        <span className="type-micro text-muted-foreground tabular-nums">{clamped}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clamped}
        className="h-1.5 w-full overflow-hidden rounded-pill bg-muted"
      >
        <div
          className="h-full rounded-pill bg-primary transition-all duration-(--duration-fast)"
          style={{ width: `${clamped}%` }}
        />
      </div>
      <div className="flex items-center justify-end pt-0.5">
        <button
          type="button"
          data-testid="export-cancel"
          disabled={state === 'cancelling'}
          onClick={onCancel}
          className="rounded-sm border border-border bg-control px-2.5 py-1 type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
