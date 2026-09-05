import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../shared/icons.js';
import { SubPlanStatusGlyph } from './cadence/plan-glyphs.js';
import { planWorkSentence } from './cadence/plan-work-context.js';
import type { PlanWorkContext, SubPlanStatus } from '../shared/plan-types.js';

/**
 * One line above the transcript saying what the agent is working on.
 *
 * The whole thing is a single row and a single target. That is a hard
 * constraint, not a preference: the workspace already carries a title bar, a tab
 * strip, and a docked composer, and a fourth band with its own button and its
 * own metrics stops being orientation and starts being a panel.
 *
 * It holds two facts, the task and the state, plus the plan title for context.
 * Progress counts live in the Plan rail. The question the agent is waiting on
 * lives in the conversation. Neither is repeated here.
 *
 * When the row is too narrow, content gives way in a fixed order - plan title
 * first, then the task title - so the task id, the agent, and the state always
 * survive. That order is expressed as flex shrink ratios rather than
 * breakpoints, because the workspace column is not the viewport and a media
 * query would measure the wrong thing.
 *
 * The accessible name always carries the full sentence, so truncation never
 * costs a screen reader anything.
 */
export function PlanWorkStrip({
  context,
  onOpenPlan,
}: {
  context: PlanWorkContext;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const sentence = planWorkSentence(context);
  const task = context.currentTask;

  return (
    <div
      role="region"
      aria-label="Current plan work"
      className="shrink-0 border-b border-border bg-background"
    >
      {/* One polite announcement per meaningful change. Tool activity is not a
          meaningful change: the transcript is already narrating it, and
          re-reading every row would make the region useless. */}
      <p role="status" aria-live="polite" className="sr-only">{sentence}</p>

      <button
        type="button"
        aria-label={`${sentence}. Open plan`}
        onClick={() => onOpenPlan(context.planId)}
        className="flex h-8 w-full items-center gap-2 px-3 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <SubPlanStatusGlyph status={glyphStatus(context)} align="center" />

        {/* aria-hidden throughout: the button's own label is the sentence, and
            reading these fragments again would stutter. */}
        <span aria-hidden="true" className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden text-[12px]">
          {task ? (
            <>
              {/* Shrinks four times faster than the task title, so it is the
                  first thing to give way. */}
              <span className="min-w-0 shrink-[4] truncate text-muted-foreground">
                {context.planTitle}
              </span>
              <span className="shrink-0 text-border-strong">/</span>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {task.execTaskId}
              </span>
              <span className="min-w-0 shrink truncate text-foreground">{task.title}</span>
            </>
          ) : (
            <span className="min-w-0 shrink truncate text-foreground">{context.planTitle}</span>
          )}
          <span className="shrink-0 text-muted-foreground">·</span>
          <span className={`min-w-0 shrink-0 truncate ${stateTone(context)}`}>
            {stateText(context)}
          </span>
        </span>

        <span aria-hidden="true" className="shrink-0 text-muted-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
    </div>
  );
}

/** Reuses the checklist mark so a task looks the same in the strip, the rail,
 *  and the Canvas. Preparation has no task, so it reads as an empty ring. */
function glyphStatus(context: PlanWorkContext): SubPlanStatus {
  if (context.state === 'blocked') return 'blocked';
  if (!context.currentTask) return 'todo';
  return 'in_progress';
}

function stateTone(context: PlanWorkContext): string {
  if (context.state === 'blocked') return 'text-danger';
  if (context.state === 'waiting') return 'text-warning';
  return 'text-muted-foreground';
}

/** The state fragment only. The plan and task are already on the row, so
 *  repeating them here would spend the width the task title needs. */
function stateText(context: PlanWorkContext): string {
  const agent = context.agentLabel || 'The agent';
  switch (context.state) {
    case 'preparing':
      return context.drifted
        ? `The plan changed. ${agent} is getting ready.`
        : `${agent} is getting the plan ready`;
    case 'working':
      return `${agent} working`;
    case 'waiting':
      return `${agent} needs your input`;
    case 'idle':
      return `${agent} is idle`;
    case 'blocked':
      return context.blockedNote ? `Blocked · ${context.blockedNote}` : 'Blocked';
    case 'stopped':
      return 'Agent stopped';
  }
}
