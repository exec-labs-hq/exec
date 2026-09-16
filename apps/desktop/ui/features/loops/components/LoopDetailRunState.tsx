import { Button } from '@astryxdesign/core/Button';

import type { LoopRun, LoopView } from '../model/contracts.js';
import { runStatusMeta, triggerLabel } from '../model/loop-presentation.js';
import { reasonText, runRecovery } from '../model/loop-run-presentation.js';
import { formatDuration, formatMoment } from '../model/loop-time-formatters.js';
import { StatePill } from './LoopSurfaceState.js';

export function LoopDetailCurrentRun({ run, loop, onOpenRun, onOpenReport, onStopRun }: {
  run: LoopRun;
  loop: LoopView;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
}): React.JSX.Element {
  const meta = runStatusMeta(run.status);
  const waiting = run.status === 'queued' ? reasonText(run.reasonCode) : null;
  return (
    <div className="mt-2">
      <StatePill variant={meta.variant} label={meta.label} />
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        {formatMoment(run.startedAtMs ?? run.createdAtMs)} · {triggerLabel(run.triggerKind)}
        {waiting ? ` · ${waiting}` : ''}
      </p>
      {run.status === 'ready' && (
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          This Run holds this Loop&apos;s place until you stop it or it reaches its {formatDuration(loop.maxRunSeconds)} limit.
        </p>
      )}
      <div className="mt-2.5 flex items-center gap-2">
        {run.status === 'ready' && <>
          <Button label="Open workspace" variant="secondary" size="sm" onClick={() => onOpenRun(run)} />
          <Button label="Open report" variant="secondary" size="sm" onClick={() => onOpenReport(run)} />
        </>}
        {run.status !== 'preparing' && <Button label="Cancel run" variant="secondary" size="sm" onClick={() => onStopRun(run)} />}
      </div>
      {run.status === 'preparing' && (
        <p className="mt-2 text-[11.5px] text-muted-foreground">
          Workspace preparation must finish before this Run can be canceled.
        </p>
      )}
    </div>
  );
}

export function LoopDetailAttention({ run, busy, onOpenRun, onRetryRun, onRunNow, onAcknowledgeRun }: {
  run: LoopRun;
  busy: boolean;
  onOpenRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
  onRunNow: () => void;
  onAcknowledgeRun: (run: LoopRun) => void;
}): React.JSX.Element {
  const recovery = runRecovery(run);
  const meta = runStatusMeta(run.status);
  return (
    <div>
      <StatePill variant={meta.variant} label={recovery?.headline ?? meta.label} />
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        {formatMoment(run.terminalAtMs ?? run.startedAtMs ?? run.createdAtMs)}
        {recovery?.detail ? ` · ${recovery.detail}` : ''}
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <Button label="Open workspace" variant="secondary" size="sm" onClick={() => onOpenRun(run)} />
        {run.status === 'blocked' && <Button label="Retry" variant="secondary" size="sm" onClick={() => onRetryRun(run)} />}
        <Button label="Run now" variant="primary" size="sm" isDisabled={busy} onClick={onRunNow} />
        <Button label="Mark as seen" variant="ghost" size="sm" onClick={() => onAcknowledgeRun(run)} />
      </div>
    </div>
  );
}
