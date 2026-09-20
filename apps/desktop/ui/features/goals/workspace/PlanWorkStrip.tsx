import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph, XGlyph } from '../../../components/icons/index.js';
import type { PlanWorkContext } from '../model/projector.js';
import type { SubPlanStatus } from '../model/contracts.js';
import { SubPlanStatusGlyph } from '../inspector/SubPlanStatusGlyph.js';

/** Compact liveness summary for the Plan work currently open in a workspace. */
export function PlanWorkStrip({ context, onOpenPlan, onDismiss }: {
  context: PlanWorkContext;
  onOpenPlan: (planId: string) => void;
  onDismiss?: () => void;
}): React.JSX.Element {
  const sentence = planWorkSentence(context);
  const task = context.currentTask;
  return (
    <div role="region" aria-label="Current plan work" className="flex h-8 w-full shrink-0 items-center border-b border-border bg-background">
      <p role="status" aria-live="polite" className="sr-only">{sentence}</p>
      <button type="button" aria-label={`${sentence}. Open plan`} onClick={() => onOpenPlan(context.planId)} className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 pr-2 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
        <SubPlanStatusGlyph status={glyphStatus(context)} align="center" />
        <span aria-hidden="true" className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden text-[12px]">
          {task ? <><span className="min-w-0 shrink-[4] truncate text-muted-foreground">{context.planTitle}</span><span className="shrink-0 text-border-strong">/</span><span className="shrink-0 font-mono text-[11px] text-muted-foreground">{task.execTaskId}</span><span className="min-w-0 shrink truncate text-foreground">{task.title}</span></> : <span className="min-w-0 shrink truncate text-foreground">{context.planTitle}</span>}
          <span className="shrink-0 text-muted-foreground">·</span>
          <span className={`min-w-0 shrink-0 truncate ${stateTone(context)}`}>{stateText(context)}</span>
        </span>
        <span aria-hidden="true" className="shrink-0 text-muted-foreground"><Icon icon={ChevronRightGlyph} size="xsm" color="inherit" /></span>
      </button>
      {onDismiss && <button type="button" aria-label="Dismiss plan work banner" onClick={(event) => { event.stopPropagation(); onDismiss(); }} className="flex h-full w-8 shrink-0 items-center justify-center text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"><Icon icon={XGlyph} size="xsm" color="inherit" /></button>}
    </div>
  );
}

/** Shared accessible sentence for the visible state fragments above. */
export function planWorkSentence(context: PlanWorkContext): string {
  const agent = context.agentLabel || 'The agent';
  const task = context.currentTask;
  const head = task ? `${context.planTitle} / ${task.execTaskId} ${task.title}` : context.planTitle;
  switch (context.state) {
    case 'preparing': return context.drifted ? `${head} · The plan changed. ${agent} is getting ready.` : `${head} · ${agent} is getting the plan ready`;
    case 'working': return `${head} · ${agent} working`;
    case 'waiting': return `${head} · ${agent} needs your input`;
    case 'idle': return `${head} · ${agent} is idle`;
    case 'blocked': return context.blockedNote ? `${head} · Blocked · ${context.blockedNote}` : `${head} · Blocked`;
    case 'stopped': return `${head} · Agent stopped`;
  }
}

function glyphStatus(context: PlanWorkContext): SubPlanStatus {
  if (context.state === 'blocked') return 'blocked';
  return context.currentTask ? 'in_progress' : 'todo';
}
function stateTone(context: PlanWorkContext): string {
  if (context.state === 'blocked') return 'text-danger';
  if (context.state === 'waiting') return 'text-warning';
  return 'text-muted-foreground';
}
function stateText(context: PlanWorkContext): string {
  const agent = context.agentLabel || 'The agent';
  switch (context.state) {
    case 'preparing': return context.drifted ? `The plan changed. ${agent} is getting ready.` : `${agent} is getting the plan ready`;
    case 'working': return `${agent} working`;
    case 'waiting': return `${agent} needs your input`;
    case 'idle': return `${agent} is idle`;
    case 'blocked': return context.blockedNote ? `Blocked · ${context.blockedNote}` : 'Blocked';
    case 'stopped': return 'Agent stopped';
  }
}
