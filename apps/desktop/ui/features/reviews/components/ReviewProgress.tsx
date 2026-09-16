import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { CheckGlyph, EndGlyph, PriorityUrgentGlyph } from '../../../components/icons/index.js';
import { reviewReasonCopy } from '../model/review-copy.js';
import { elapsedSince, useDisplayClock } from '../runtime/useReviewDisplayClock.js';

export interface ReviewRunView {
  id: string;
  harnessLabel: string;
  modelLabel: string;
  state: string;
  reasonCode?: string | null;
  startedAt?: number | null;
  completedAt?: number | null;
  commentCount?: number;
}

export const SEVERITY_ORDER: Readonly<Record<string, number>> = { high: 0, med: 1, low: 2 };

export function severityLabel(severity: string): string {
  if (severity === 'high') return 'High';
  if (severity === 'med') return 'Medium';
  return 'Low';
}

export function severityTone(severity: string): string {
  if (severity === 'high') return 'text-danger';
  if (severity === 'med') return 'text-warning';
  return 'text-muted-foreground';
}

export function severitySummary(counts: Record<string, number>): string {
  return ['high', 'med', 'low'].filter((severity) => (counts[severity] ?? 0) > 0)
    .map((severity) => `${counts[severity]} ${severityLabel(severity).toLowerCase()}`).join(' · ');
}

export function isTerminalRun(state: string): boolean {
  return state === 'succeeded' || state === 'failed' || state === 'stopped';
}

function countLabel(count: number, noun: string): string { return `${count} ${noun}${count === 1 ? '' : 's'}`; }
function runStatus(run: ReviewRunView, now: number): string {
  switch (run.state) {
    case 'queued': return 'Waiting';
    case 'running': { const elapsed = elapsedSince(run.startedAt, now); return elapsed ? `Reviewing · ${elapsed}` : 'Reviewing'; }
    case 'succeeded': return countLabel(run.commentCount ?? 0, 'comment');
    case 'stopped': return 'Stopped';
    default: return 'Unavailable';
  }
}
function RunGlyph({ state }: { state: string }): React.JSX.Element {
  if (state === 'running') return <LoadingIndicator size="sm" label="Review in progress" visuallyHidden />;
  if (state === 'succeeded') return <span className="grid place-items-center text-success"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>;
  if (state === 'stopped') return <Icon icon={EndGlyph} size="xsm" color="inherit" />;
  if (state === 'queued') return <span aria-hidden="true" className="h-2 w-2 rounded-pill border border-border-strong" />;
  return <span className="grid place-items-center text-warning"><Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" /></span>;
}

/** Review progress rows shared by the saved-worktree and Plan review rails. */
export function ReviewProgress({ runs, headline, onStop }: {
  runs: readonly ReviewRunView[];
  headline?: string;
  onStop?: () => void;
}): React.JSX.Element {
  const finished = runs.filter((run) => isTerminalRun(run.state)).length;
  const running = finished < runs.length;
  useDisplayClock(running);
  const now = Date.now();
  const summary = running ? `${finished} of ${runs.length} reviewers finished` : `${countLabel(runs.length, 'reviewer')} finished`;
  return <div className="min-w-0">
    {headline && <p className="truncate type-micro text-muted-foreground">{headline}</p>}
    <div className={(headline ? 'mt-1.5 ' : '') + 'flex flex-col gap-1.5'}>
      {runs.map((run) => <div key={run.id} className="min-w-0">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="grid h-3.5 w-3.5 shrink-0 place-items-center"><RunGlyph state={run.state} /></span>
          <span className="min-w-0 flex-1 truncate type-micro text-foreground">{run.harnessLabel}<span className="text-muted-foreground"> · {run.modelLabel}</span></span>
          <span className={'shrink-0 pl-1.5 type-micro ' + (run.state === 'failed' ? 'text-warning' : 'text-muted-foreground')}>{runStatus(run, now)}</span>
        </div>
        {run.state === 'failed' && <p className="mt-0.5 pl-5 type-micro leading-[1.45] text-warning">{reviewReasonCopy(run.reasonCode)}</p>}
      </div>)}
    </div>
    <div className="mt-2 flex items-center gap-1.5">
      <p aria-live="polite" className="min-w-0 flex-1 truncate type-micro text-muted-foreground">{summary}</p>
      {running && onStop && <button type="button" onClick={onStop} className="h-6 shrink-0 rounded-compact-control px-1.5 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Stop</button>}
    </div>
  </div>;
}
