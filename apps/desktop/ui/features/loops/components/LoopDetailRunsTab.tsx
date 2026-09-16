import { Button } from '@astryxdesign/core/Button';
import { useMemo, useState } from 'react';

import type { LoopRun, LoopView } from '../model/contracts.js';
import { isTerminalLoopRun, runNeedsAttention } from '../model/loop-activity.js';
import { formatMoment } from '../model/loop-time-formatters.js';
import { LoopDetailRunRow } from './LoopDetailRunRow.js';

type RunFilter = 'all' | 'active' | 'attention' | 'stopped';

export function LoopDetailRunsTab({
  loop,
  runs,
  hasMore,
  loadingMore,
  onLoadMore,
  onOpenRun,
  onOpenReport,
  onStopRun,
  onRetryRun,
}: {
  loop: LoopView;
  runs: LoopRun[];
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
}): React.JSX.Element {
  const [filter, setFilter] = useState<RunFilter>('all');
  const visible = useMemo(
    () => runs.filter((run) => {
      if (filter === 'active') return !isTerminalLoopRun(run) && !runNeedsAttention(run);
      if (filter === 'attention') return runNeedsAttention(run);
      return filter !== 'stopped' || run.status === 'stopped';
    }),
    [runs, filter],
  );

  if (runs.length === 0) {
    return (
      <div className="rounded-card border border-border bg-card/40 px-4 py-10 text-center">
        <p className="text-[12.5px] text-foreground">No Runs yet.</p>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          {loop.nextDueAtMs
            ? `The first Run is scheduled for ${formatMoment(loop.nextDueAtMs)}.`
            : 'Choose Run now to start one.'}
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-2 flex items-center gap-0.5" role="tablist" aria-label="Filter Runs">
        {(
          [
            ['all', 'All'],
            ['active', 'Active'],
            ['attention', 'Needs attention'],
            ['stopped', 'Stopped'],
          ] as Array<[RunFilter, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            className={`h-7 rounded-sm px-2.5 text-[11.5px] outline-none transition-colors duration-(--duration-fast) focus-visible:bg-accent ${filter === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <ul className="overflow-hidden rounded-card border border-border bg-card/40">
        {visible.map((run) => (
          <LoopDetailRunRow
            key={run.id}
            run={run}
            detailed
            onOpenRun={onOpenRun}
            onOpenReport={onOpenReport}
            onStopRun={onStopRun}
            onRetryRun={onRetryRun}
          />
        ))}
        {visible.length === 0 && (
          <li className="px-4 py-4 text-[12.5px] text-muted-foreground">No Runs match this filter.</li>
        )}
      </ul>
      {hasMore && (
        <div className="mt-2 flex justify-center">
          <Button
            label={loadingMore ? 'Loading…' : 'Show older Runs'}
            variant="secondary"
            size="sm"
            isDisabled={loadingMore}
            onClick={onLoadMore}
          />
        </div>
      )}
    </div>
  );
}
