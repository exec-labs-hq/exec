import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';

import type { RunStatus, TriggerKind } from '../model/contracts.js';

export function TeamDot(): React.JSX.Element {
  return <span className="px-1 text-muted-foreground/50">·</span>;
}

export function TeamFact({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="min-w-0">
      <p className="text-[10px] uppercase tracking-[0.06em] text-muted-foreground">{label}</p>
      <div className="mt-1 truncate text-[12.5px] text-foreground">{children}</div>
    </div>
  );
}

export function TeamStatePill({ variant, label }: { variant: StatusDotVariant; label: string }): React.JSX.Element {
  return (
    <span className="inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-sm text-[11px] text-muted-foreground">
      <span aria-hidden="true" className="inline-flex">
        <StatusDot variant={variant} label={label} />
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}

export function teamRunStatusMeta(status: RunStatus): { variant: StatusDotVariant; label: string } {
  switch (status) {
    case 'queued': return { variant: 'neutral', label: 'Queued' };
    case 'preparing': return { variant: 'accent', label: 'Preparing' };
    case 'ready': return { variant: 'success', label: 'Workspace ready' };
    case 'blocked': return { variant: 'warning', label: 'Blocked' };
    case 'failed': return { variant: 'error', label: 'Failed' };
    case 'time_limit_exceeded': return { variant: 'warning', label: 'Time limit exceeded' };
    case 'stopped': return { variant: 'neutral', label: 'Stopped' };
  }
}

export function teamTriggerLabel(trigger: TriggerKind): string {
  switch (trigger) {
    case 'goal_initial': return 'Goal';
    case 'schedule': return 'Schedule';
    case 'run_now': return 'Run now';
  }
}

export function formatTeamMoment(ms: number): string {
  if (!ms) return '\u2014';
  const at = new Date(ms);
  const now = new Date();
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (value: Date): number =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Tomorrow, ${time}`;
  if (days === -1) return `Yesterday, ${time}`;
  return `${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}
