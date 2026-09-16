import { Icon } from '@astryxdesign/core/Icon';

import { HarnessIcon } from '../../agents/public.js';
import { elapsedLabel, failureSentence, livenessLabel, runAggregate, workingCount, type RunView, type WorkerView } from '../model/contracts.js';

export function ParentOrchestrationStrip({ run, nowMs, onOpenWorkers, onAcknowledge }: { run: RunView; nowMs: number; onOpenWorkers: () => void; onAcknowledge?: () => void }): React.JSX.Element {
  const sentence = parentSentence(run, nowMs);
  return <div role="region" aria-label="Delegated workers" className="flex h-8 w-full shrink-0 items-center border-b border-border bg-background">
    <p role="status" aria-live="polite" className="sr-only">{sentence}</p>
    <button type="button" aria-label={`${sentence}. Open workers`} onClick={onOpenWorkers} className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 pr-2 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
      <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dotTone(runAggregate(run))}`} /><span aria-hidden="true" className="min-w-0 flex-1 truncate text-[12px] text-foreground">{sentence}</span>
    </button>
    {onAcknowledge && <button type="button" onClick={onAcknowledge} className="mr-1 flex h-6 shrink-0 items-center rounded-sm px-2 text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">Dismiss</button>}
  </div>;
}

export function WorkerContextStrip({ worker, parentTitle, nowMs, onOpenParent }: { worker: WorkerView; parentTitle: string; nowMs: number; onOpenParent: () => void }): React.JSX.Element {
  const failure = failureSentence(worker.failureCode);
  const elapsed = elapsedLabel(worker.startedAtMs, nowMs);
  const label = `Parent: ${parentTitle}. Role: ${worker.roleName}. ${livenessLabel(worker)}`;
  return <div role="region" aria-label="Worker context" className="flex h-8 w-full shrink-0 items-center border-b border-border bg-background">
    <button type="button" aria-label={`${label}. Open parent chat`} onClick={onOpenParent} className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 pr-2 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
      <HarnessIcon harnessId={worker.harnessId} label="" size="sm" />
      <span aria-hidden="true" className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden text-[12px]"><span className="shrink-0 text-muted-foreground">Parent</span><span className="min-w-0 shrink truncate text-foreground">{parentTitle}</span><span className="shrink-0 text-border-strong">·</span><span className="shrink-0 text-muted-foreground">{worker.roleName}</span><span className="shrink-0 text-border-strong">·</span><span className={`min-w-0 shrink-0 truncate ${failure ? 'text-warning' : 'text-muted-foreground'}`}>{failure ?? livenessLabel(worker)}{!failure && elapsed && worker.liveness === 'working' ? ` ${elapsed}` : ''}</span></span>
      <span aria-hidden="true" className="shrink-0 text-muted-foreground"><Icon icon={ChevronGlyph} /></span>
    </button>
  </div>;
}

function parentSentence(run: RunView, nowMs: number): string {
  const total = run.workers.length;
  const working = workingCount(run);
  const needing = run.workers.filter((worker) => worker.liveness === 'needs_parent');
  const stopped = run.workers.filter((worker) => worker.liveness === 'stopped' || worker.liveness === 'failed');
  const ready = run.workers.filter((worker) => worker.liveness === 'ready');
  const parts = [`${total} ${total === 1 ? 'worker' : 'workers'}`];
  const longest = run.workers.filter((worker) => worker.liveness === 'working').sort((a, b) => (a.startedAtMs ?? nowMs) - (b.startedAtMs ?? nowMs))[0];
  if (needing[0]) parts.push(`${needing[0].roleName} needs review`);
  else if (working > 0 && longest) parts.push(`${longest.roleName} working${elapsedLabel(longest.startedAtMs, nowMs) ? ` ${elapsedLabel(longest.startedAtMs, nowMs)}` : ''}${longest.lastActivity ? ` · ${longest.lastActivity}` : ''}`);
  else if (run.workers.some((worker) => worker.liveness === 'starting')) parts.push('Preparing workers');
  else if (stopped[0]) parts.push(`${stopped[0].roleName} stopped. Review changes before retrying.`);
  else if (ready.length > 0) parts.push('Ready to review');
  return parts.join(' · ');
}

function dotTone(aggregate: ReturnType<typeof runAggregate>): string {
  if (aggregate === 'needs_parent') return 'bg-warning';
  if (aggregate === 'stopped') return 'bg-danger';
  if (aggregate === 'ready') return 'bg-success';
  return 'bg-primary';
}

function ChevronGlyph(props: React.SVGProps<SVGSVGElement>): React.JSX.Element {
  return <svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true" {...props}><path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
