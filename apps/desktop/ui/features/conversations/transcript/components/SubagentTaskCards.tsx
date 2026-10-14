import { useState } from 'react';

import type { HarnessSubagentTask } from '../../../../entities/harness/model/ledger.js';
import { HarnessIcon } from '../../../agents/HarnessIcon.js';

type Status = HarnessSubagentTask['status'];

/**
 * A sub-agent is the coding agent's own child worker, not an Exec delegated
 * worker (those get their own tab). It lives inside the parent turn, so it is
 * shown here as a compact, subordinate card rather than a transcript row.
 *
 * The visual language is borrowed from the workspace tab: colour is identity
 * (an agent-toned indicator) and motion is liveness (a working child breathes).
 * Each row expands into a focused detail, the way a worker tab opens into a
 * conversation, so a curious user can look closer and then collapse back.
 */
const STATUS: Record<Status, { label: string; dot: string; live: boolean }> = {
  working: { label: 'Working', dot: 'bg-agent', live: true },
  waiting: { label: 'Waiting', dot: 'bg-act', live: false },
  idle: { label: 'Idle', dot: 'bg-muted-foreground', live: false },
  completed: { label: 'Done', dot: 'bg-primary', live: false },
  failed: { label: 'Couldn\u2019t finish', dot: 'bg-destructive', live: false },
  interrupted: { label: 'Stopped', dot: 'bg-muted-foreground', live: false },
};

function formatElapsed(startedAt: number, endAt: number): string {
  const totalSeconds = Math.max(0, Math.round((endAt - startedAt) / 1000));
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const mm = String(minutes).padStart(hours > 0 ? 2 : 1, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function SubagentTaskCards({
  tasks,
  harnessId,
}: {
  tasks: readonly HarnessSubagentTask[];
  /** The parent's coding agent, whose icon each sub-agent inherits. */
  harnessId?: string | null;
}): React.JSX.Element | null {
  const [openId, setOpenId] = useState<string | null>(null);
  if (tasks.length === 0) return null;

  const workingCount = tasks.reduce((count, task) => (task.status === 'working' ? count + 1 : count), 0);

  return (
    <section className="flex w-full min-w-0 flex-col gap-1.5" aria-label="Agent sub-tasks">
      <div className="flex items-baseline justify-between gap-2">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Agent sub-tasks</span>
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Inside this coding agent</span>
        {workingCount > 0 && (
          <span className="type-hint normal-case tracking-normal text-muted-foreground">{workingCount} working</span>
        )}
      </div>
      <ol className="flex w-full min-w-0 flex-col overflow-hidden rounded-card border border-border bg-card">
        {tasks.map((task, index) => {
          const status = STATUS[task.status];
          const open = openId === task.id;
          const detailId = `subagent-detail-${task.id}`;
          const hasRole = task.role !== null && task.role !== task.label;
          const elapsed = formatElapsed(task.startedAt, task.completedAt ?? task.updatedAt);
          return (
            <li key={task.id} className={index > 0 ? 'border-t border-border' : undefined}>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={detailId}
                onClick={() => setOpenId(open ? null : task.id)}
                className="grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-2 text-left transition-colors duration-(--duration-fast) interactive-surface"
              >
                <span className="flex shrink-0 items-center gap-1.5">
                  {harnessId && (
                    <HarnessIcon harnessId={harnessId} label={harnessId} size="sm" />
                  )}
                  <span
                    aria-hidden="true"
                    className={`size-1.5 shrink-0 rounded-pill ${status.dot} ${status.live ? 'animate-pulse' : ''}`}
                  />
                </span>
                <span className="flex min-w-0 items-baseline gap-x-2">
                  <span className="max-w-full shrink-0 truncate type-caption font-medium text-foreground" title={task.label}>{task.label}</span>
                  {hasRole && (
                    <span className="min-w-0 flex-1 truncate type-hint normal-case tracking-normal text-muted-foreground" title={task.role ?? undefined}>{task.role}</span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 type-hint normal-case tracking-normal text-muted-foreground">
                  <span className="tabular-nums">{elapsed}</span>
                  <span>{status.label}</span>
                </span>
              </button>
              {open && (
                <dl id={detailId} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-border bg-muted/20 px-3 py-2 type-hint normal-case tracking-normal">
                  <dt className="text-muted-foreground">Status</dt>
                  <dd className="min-w-0 text-foreground">{status.label}</dd>
                  {hasRole && (
                    <>
                      <dt className="text-muted-foreground">Role</dt>
                      <dd className="min-w-0 truncate text-foreground" title={task.role ?? undefined}>{task.role}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">{task.completedAt !== null ? 'Ran for' : 'Running for'}</dt>
                  <dd className="min-w-0 tabular-nums text-foreground">{elapsed}</dd>
                </dl>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
