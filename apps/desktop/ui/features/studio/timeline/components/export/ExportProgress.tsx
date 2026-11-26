import { Button } from '@astryxdesign/core/Button';
import { ProgressBar } from '../../../../../components/ProgressBar.js';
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
    <div data-testid="export-progress" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="type-caption font-medium text-foreground">{label}</span>
        <span className="type-button text-muted-foreground tabular-nums">{clamped}%</span>
      </div>
      <ProgressBar label={label} value={clamped} />
      <div className="flex items-center justify-end pt-0.5">
        <Button
          label={state === 'cancelling' ? 'Cancelling…' : 'Cancel'}
          variant="secondary"
          size="sm"
          data-testid="export-cancel"
          isDisabled={state === 'cancelling'}
          isLoading={state === 'cancelling'}
          onClick={onCancel}
        />
      </div>
    </div>
  );
}
