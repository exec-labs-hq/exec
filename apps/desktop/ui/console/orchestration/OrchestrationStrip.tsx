/**
 * The one compact line above a transcript that says what delegation is doing.
 *
 * Two shapes share this file because they are the same visual weight and the
 * same rule as `PlanWorkStrip`: one line, one highest-priority state, one
 * relevant elapsed activity, never a token stream. The parent strip aggregates
 * a run; the worker context strip names a worker's parent and role.
 *
 * Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { HarnessIcon } from '../HarnessIcon.js';
import {
  elapsedLabel,
  failureSentence,
  livenessLabel,
  runAggregate,
  workingCount,
  type RunView,
  type WorkerView,
} from '../../shared/orchestration-types.js';

/**
 * The parent's strip: an aggregate of its run, shown above the parent chat.
 *
 * It carries the whole sentence in its accessible label, so truncation never
 * costs a screen reader anything, and it announces one polite update per
 * aggregate change rather than per token.
 */
export function ParentOrchestrationStrip({
  run,
  nowMs,
  onOpenWorkers,
  onAcknowledge,
}: {
  run: RunView;
  nowMs: number;
  /** Open the run's workers, e.g. by revealing the first worker's tab. */
  onOpenWorkers: () => void;
  /** Present only when the run has settled and is waiting to be acknowledged. */
  onAcknowledge?: () => void;
}): React.JSX.Element {
  const sentence = parentSentence(run, nowMs);
  const aggregate = runAggregate(run);
  return (
    <div
      role="region"
      aria-label="Delegated workers"
      className="flex h-8 w-full shrink-0 items-center border-b border-border bg-background"
    >
      <p role="status" aria-live="polite" className="sr-only">{sentence}</p>
      <button
        type="button"
        aria-label={`${sentence}. Open workers`}
        onClick={onOpenWorkers}
        className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 pr-2 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dotTone(aggregate)}`} />
        <span aria-hidden="true" className="min-w-0 flex-1 truncate text-[12px] text-foreground">
          {sentence}
        </span>
      </button>
      {onAcknowledge && (
        <button
          type="button"
          onClick={onAcknowledge}
          className="mr-1 flex h-6 shrink-0 items-center rounded-sm px-2 text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          Dismiss
        </button>
      )}
    </div>
  );
}

/**
 * A worker's context strip: who its parent is and which role it is playing,
 * shown above the worker's own transcript so a delegated tab never looks like
 * an independent one.
 */
export function WorkerContextStrip({
  worker,
  parentTitle,
  nowMs,
  onOpenParent,
}: {
  worker: WorkerView;
  parentTitle: string;
  nowMs: number;
  onOpenParent: () => void;
}): React.JSX.Element {
  const failure = failureSentence(worker.failureCode);
  const elapsed = elapsedLabel(worker.startedAtMs, nowMs);
  const label = `Parent: ${parentTitle}. Role: ${worker.roleName}. ${livenessLabel(worker)}`;
  return (
    <div
      role="region"
      aria-label="Worker context"
      className="flex h-8 w-full shrink-0 items-center border-b border-border bg-background"
    >
      <button
        type="button"
        aria-label={`${label}. Open parent chat`}
        onClick={onOpenParent}
        className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 pr-2 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <HarnessIcon harnessId={worker.harnessId} label="" size="sm" />
        <span aria-hidden="true" className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden text-[12px]">
          <span className="shrink-0 text-muted-foreground">Parent</span>
          <span className="min-w-0 shrink truncate text-foreground">{parentTitle}</span>
          <span className="shrink-0 text-border-strong">·</span>
          <span className="shrink-0 text-muted-foreground">{worker.roleName}</span>
          <span className="shrink-0 text-border-strong">·</span>
          <span className={`min-w-0 shrink-0 truncate ${failure ? 'text-warning' : 'text-muted-foreground'}`}>
            {failure ?? livenessLabel(worker)}
            {!failure && elapsed && worker.liveness === 'working' ? ` ${elapsed}` : ''}
          </span>
        </span>
        <span aria-hidden="true" className="shrink-0 text-muted-foreground">
          <Icon icon={ChevronGlyph} />
        </span>
      </button>
    </div>
  );
}

function parentSentence(run: RunView, nowMs: number): string {
  const total = run.workers.length;
  const working = workingCount(run);
  const needing = run.workers.filter((worker) => worker.liveness === 'needs_parent');
  const stopped = run.workers.filter(
    (worker) => worker.liveness === 'stopped' || worker.liveness === 'failed',
  );
  const ready = run.workers.filter((worker) => worker.liveness === 'ready');

  const parts: string[] = [`${total} ${total === 1 ? 'worker' : 'workers'}`];

  // The longest-running live worker earns the elapsed detail, matching the
  // design's "Implementer working 12m" line.
  const longest = run.workers
    .filter((worker) => worker.liveness === 'working')
    .sort((a, b) => (a.startedAtMs ?? nowMs) - (b.startedAtMs ?? nowMs))[0];

  if (needing[0]) {
    parts.push(`${describe(needing[0])} needs review`);
  } else if (working > 0 && longest) {
    const elapsed = elapsedLabel(longest.startedAtMs, nowMs);
    const activity = longest.lastActivity ? ` · ${longest.lastActivity}` : '';
    parts.push(`${longest.roleName} working${elapsed ? ` ${elapsed}` : ''}${activity}`);
  } else if (run.workers.some((worker) => worker.liveness === 'starting')) {
    parts.push('Preparing workers');
  } else if (stopped[0]) {
    parts.push(`${describe(stopped[0])} stopped. Review changes before retrying.`);
  } else if (ready.length > 0) {
    parts.push('Ready to review');
  }
  return parts.join(' · ');
}

function describe(worker: WorkerView): string {
  return worker.roleName;
}

function dotTone(aggregate: ReturnType<typeof runAggregate>): string {
  switch (aggregate) {
    case 'needs_parent':
      return 'bg-warning';
    case 'stopped':
      return 'bg-danger';
    case 'ready':
      return 'bg-success';
    case 'working':
    case 'preparing':
      return 'bg-primary';
  }
}

function ChevronGlyph(props: React.SVGProps<SVGSVGElement>): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true" {...props}>
      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
