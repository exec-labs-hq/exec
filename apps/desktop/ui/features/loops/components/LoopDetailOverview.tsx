import { Button } from '@astryxdesign/core/Button';

import type { LoopRun, LoopView } from '../model/contracts.js';
import { isTerminalLoopRun, runNeedsAttention } from '../model/loop-activity.js';
import { triggerMeta } from '../model/loop-presentation.js';
import { reasonText } from '../model/loop-run-presentation.js';
import { formatDuration, formatMoment } from '../model/loop-time-formatters.js';
import { Fact, SECTION_LABEL } from './LoopSurfaceState.js';
import { LoopDetailRunRow } from './LoopDetailRunRow.js';
import { LoopDetailAttention, LoopDetailCurrentRun } from './LoopDetailRunState.js';

export function LoopDetailOverview({
  loop,
  runs,
  busy,
  onRunNow,
  onOpenRun,
  onOpenReport,
  onStopRun,
  onRetryRun,
  onRetrySync,
  onAcknowledgeRun,
  onViewAll,
}: {
  loop: LoopView;
  runs: LoopRun[];
  busy: boolean;
  onRunNow: () => void;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
  onRetrySync: () => void;
  onAcknowledgeRun: (run: LoopRun) => void;
  onViewAll: () => void;
}): React.JSX.Element {
  const current = runs.find((run) => !isTerminalLoopRun(run) && !runNeedsAttention(run)) ?? null;
  const problems = runs.filter((run) => runNeedsAttention(run)).slice(0, 3);
  const recent = runs.filter((run) => run !== current && !problems.includes(run)).slice(0, 3);

  return (
    <div className="space-y-3">
      <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
        <p className={SECTION_LABEL}>Objective</p>
        <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
          {loop.objective}
        </p>
        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-border pt-3 sm:grid-cols-4">
          <Fact label="Project">{loop.projectName}</Fact>
          <Fact label="Trigger">{triggerMeta(loop.type).label}</Fact>
          <Fact label="Next Run">
            {loop.state === 'paused' ? 'Paused' : formatMoment(loop.nextDueAtMs)}
          </Fact>
          <Fact label="Time limit">{formatDuration(loop.maxRunSeconds)}</Fact>
        </div>
      </section>

      {loop.syncState === 'needs-attention' && <LoopDetailSyncNotice onRetry={onRetrySync} />}

      <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
        <p className={SECTION_LABEL}>Current Run</p>
        {current ? (
          <LoopDetailCurrentRun
            run={current}
            loop={loop}
            onOpenRun={onOpenRun}
            onOpenReport={onOpenReport}
            onStopRun={onStopRun}
          />
        ) : (
          <LoopDetailEmptyCurrentRun loop={loop} busy={busy} onRunNow={onRunNow} />
        )}
        {loop.latestDecision?.decision === 'skipped' && (
          <p className="mt-3 text-[11.5px] text-muted-foreground">
            {formatMoment(loop.latestDecision.occurrenceMs ?? loop.latestDecision.decidedAtMs)}
            {' '}skipped: {reasonText(loop.latestDecision.reasonCode)?.toLowerCase()}.
          </p>
        )}
      </section>

      {problems.length > 0 && (
        <section className="rounded-card border border-border bg-card/40">
          <p className={`px-3.5 pt-3 ${SECTION_LABEL}`}>Recent problems</p>
          <div className="divide-y divide-border">
            {problems.map((run) => (
              <div key={run.id} className="px-3.5 py-3">
                <LoopDetailAttention
                  run={run}
                  busy={busy}
                  onOpenRun={onOpenRun}
                  onRetryRun={onRetryRun}
                  onRunNow={onRunNow}
                  onAcknowledgeRun={onAcknowledgeRun}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {recent.length > 0 && (
        <section className="rounded-card border border-border bg-card/40">
          <div className="flex items-center justify-between px-3.5 py-2.5">
            <p className={SECTION_LABEL}>Recent Runs</p>
            <button
              type="button"
              className="rounded-sm text-[11.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
              onClick={onViewAll}
            >
              View all
            </button>
          </div>
          <ul className="border-t border-border">
            {recent.map((run) => (
              <LoopDetailRunRow key={run.id} run={run} onOpenRun={onOpenRun} onOpenReport={onOpenReport} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function LoopDetailSyncNotice({ onRetry }: { onRetry: () => void }): React.JSX.Element {
  return (
    <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
      <p className="text-[12.5px] text-foreground">Could not save Loop</p>
      <p className="mt-1 text-[11.5px] text-muted-foreground">
        This Loop runs normally on this computer. Your team cannot see it yet.
      </p>
      <div className="mt-2.5">
        <Button label="Try again" variant="secondary" size="sm" onClick={onRetry} />
      </div>
    </section>
  );
}

function LoopDetailEmptyCurrentRun({ loop, busy, onRunNow }: {
  loop: LoopView;
  busy: boolean;
  onRunNow: () => void;
}): React.JSX.Element {
  return (
    <div className="mt-2 flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-[12.5px] text-foreground">No Runs yet.</p>
        <p className="mt-0.5 text-[11.5px] text-muted-foreground">
          {loop.state === 'paused'
            ? 'This Loop is paused.'
            : loop.nextDueAtMs
              ? `The first Run is scheduled for ${formatMoment(loop.nextDueAtMs)}.`
              : 'Run it now whenever you are ready.'}
        </p>
      </div>
      <Button label="Run now" variant="primary" size="sm" isDisabled={busy} onClick={onRunNow} />
    </div>
  );
}
