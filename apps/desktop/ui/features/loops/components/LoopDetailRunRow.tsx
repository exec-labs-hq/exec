import type { LoopRun } from '../model/contracts.js';
import { canCancelLoopRun } from '../model/loop-activity.js';
import { runStatusMeta, triggerLabel } from '../model/loop-presentation.js';
import { reasonText } from '../model/loop-run-presentation.js';
import { formatElapsed, formatMoment } from '../model/loop-time-formatters.js';
import { Dot, StatePill } from './LoopSurfaceState.js';

export function LoopDetailRunRow({ run, detailed, onOpenRun, onOpenReport, onStopRun, onRetryRun }: {
  run: LoopRun;
  detailed?: boolean;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun?: (run: LoopRun) => void;
  onRetryRun?: (run: LoopRun) => void;
}): React.JSX.Element {
  const meta = runStatusMeta(run.status);
  return (
    <li className="flex items-center gap-3 border-b border-border px-3.5 py-1.5 last:border-b-0">
      <span className="min-w-0 flex-1">
        <StatePill variant={meta.variant} label={meta.label} quiet />
        <span className="mt-0.5 flex min-w-0 items-center text-[11.5px] text-muted-foreground">
          <span className="truncate">{formatMoment(run.startedAtMs ?? run.scheduledForMs ?? run.createdAtMs)}</span>
          <Dot />
          <span className="truncate">{triggerLabel(run.triggerKind)}</span>
          {detailed && <><Dot /><span className="truncate">{formatElapsed(run)}</span></>}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <LoopDetailOpenAction run={run} onOpenRun={onOpenRun} onOpenReport={onOpenReport} />
        {onRetryRun && run.status === 'blocked' && <DetailRowAction label="Retry" onSelect={() => onRetryRun(run)} />}
        {onStopRun && canCancelLoopRun(run) && <DetailRowAction label="Cancel run" onSelect={() => onStopRun(run)} />}
      </span>
    </li>
  );
}

function LoopDetailOpenAction({ run, onOpenRun, onOpenReport }: {
  run: LoopRun;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
}): React.JSX.Element {
  if (run.status === 'queued') {
    return <span className="text-[11.5px] text-muted-foreground">{reasonText(run.reasonCode) ?? 'Waiting'}</span>;
  }
  if (run.status === 'preparing') return <span className="text-[11.5px] text-muted-foreground">Preparing…</span>;
  if (run.status === 'failed') {
    return <span className="text-[11.5px] text-muted-foreground">{reasonText(run.reasonCode) ?? 'Could not start'}</span>;
  }
  return <>
    <DetailRowAction label="Open" onSelect={() => onOpenRun(run)} />
    <DetailRowAction label="Report" onSelect={() => onOpenReport(run)} />
  </>;
}

export function DetailRowAction({ label, onSelect }: {
  label: string;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="rounded-sm px-2 py-1 text-[11.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
      onClick={onSelect}
    >
      {label}
    </button>
  );
}
