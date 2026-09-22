import React, { useState, useRef, useEffect } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Token } from '@astryxdesign/core/Token';
import { ChevronRightGlyph, PlanGlyph, XGlyph } from '../../../components/icons/index.js';
import type { PlanWorkContext, PlanWorkState } from '../model/projector.js';

export interface PlanWorkStripProps {
  context: PlanWorkContext;
  onOpenPlan: (planId: string) => void;
  onDismiss?: () => void;
}

/**
 * Modern, sleek compact liveness summary for the Plan work currently open in a workspace.
 * Follows Astryx design tokens with leftmost status wording, center space, and rightmost Token + actions.
 */
export function PlanWorkStrip({
  context,
  onOpenPlan,
  onDismiss,
}: PlanWorkStripProps): React.JSX.Element {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const handleMouseEnter = () => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setIsModalOpen(true), 250);
  };

  const handleMouseLeave = () => {
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setIsModalOpen(false), 200);
  };

  useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    };
  }, []);

  const sentence = planWorkSentence(context);
  const task = context.currentTask;
  const tokenProps = planTokenProps(context.state);

  const headline = task
    ? `${task.execTaskId} ${task.title}`
    : stateText(context);

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label="Current plan work"
      className="relative flex h-8 w-full shrink-0 items-center justify-between border-b border-border bg-background px-3"
      onMouseLeave={handleMouseLeave}
    >
      <p role="status" aria-live="polite" className="sr-only">
        {sentence}
      </p>

      {/* Leftmost side: Icon, Plan title, dot, and concise task headline */}
      <div
        className="flex min-w-0 max-w-[70%] items-center gap-2 cursor-pointer select-none"
        onClick={() => onOpenPlan(context.planId)}
        onMouseEnter={handleMouseEnter}
        onFocus={() => setIsModalOpen(true)}
      >
        <div className="flex size-4.5 shrink-0 items-center justify-center rounded-sm bg-primary/10 text-primary">
          <Icon icon={PlanGlyph} size="xsm" color="inherit" />
        </div>

        <div className="flex min-w-0 items-center gap-1.5 text-[12px]">
          <span className="shrink-0 font-medium text-foreground transition-colors hover:text-primary">
            {context.planTitle}
          </span>
          <span className="shrink-0 text-muted-foreground/60">·</span>
          <span className="truncate text-muted-foreground transition-colors hover:text-foreground">
            {headline}
          </span>
        </div>
      </div>

      {/* Center: Expansive space automatically handled by justify-between */}

      {/* Rightmost side: Open Plan button, Astryx Token pill, and Dismiss button */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => onOpenPlan(context.planId)}
          title={`Open plan ${context.planTitle}`}
          aria-label={`Open plan ${context.planTitle}`}
          className="flex h-5 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <span>Plan</span>
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </button>

        <Token
          size="sm"
          color={tokenProps.color}
          label={tokenProps.label}
          className="shrink-0 font-medium"
        />

        {onDismiss && (
          <button
            type="button"
            aria-label="Dismiss plan work banner"
            onClick={(event) => {
              event.stopPropagation();
              onDismiss();
            }}
            className="flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>
        )}
      </div>

      {/* Hover Modal for Full Plan & Task Details */}
      {isModalOpen && (
        <div
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          className="absolute left-3 top-[calc(100%+4px)] z-50 flex w-[420px] flex-col gap-2.5 rounded-card border border-border bg-popover p-3 text-popover-foreground shadow-floating animate-in fade-in zoom-in-95 duration-100"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex size-6 items-center justify-center rounded-sm bg-primary/10 text-primary">
                <Icon icon={PlanGlyph} size="xsm" color="inherit" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-[12.5px] font-semibold text-foreground leading-tight">
                  {context.planTitle}
                </h3>
                <span className="truncate text-[11px] text-muted-foreground">
                  {context.agentLabel || 'Agent'} · {context.slug}
                </span>
              </div>
            </div>
            <Token
              size="sm"
              color={tokenProps.color}
              label={tokenProps.label}
              className="shrink-0 font-medium"
            />
          </div>

          {/* Progress row */}
          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span>Tasks progress</span>
            <span className="font-mono text-[11px]">
              {context.completedCount} of {context.totalCount} Tasks
            </span>
          </div>

          {/* Current Objective - Scrollable */}
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              Current objective
            </span>
            <div className="exec-scrollable max-h-48 overflow-y-auto rounded-sm border border-border/60 bg-muted/35 p-2.5 text-[12px] leading-relaxed text-foreground whitespace-pre-wrap select-text">
              {task
                ? `${task.execTaskId}: ${task.title}${context.blockedNote ? `\n\nBlocked reason: ${context.blockedNote}` : ''}`
                : stateText(context)}
            </div>
          </div>

          {/* Next Task if present */}
          {context.nextTask && (
            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">
                Up next
              </span>
              <div className="rounded-sm border border-border/50 bg-card/60 p-2 text-[11.5px] text-muted-foreground">
                <span className="font-mono text-[11px] text-foreground font-medium mr-1.5">
                  {context.nextTask.execTaskId}
                </span>
                {context.nextTask.title}
              </div>
            </div>
          )}

          {/* Open full plan button */}
          <button
            type="button"
            onClick={() => {
              setIsModalOpen(false);
              onOpenPlan(context.planId);
            }}
            className="flex h-7 w-full items-center justify-center gap-1.5 rounded-sm bg-primary/10 text-[11.5px] font-medium text-primary transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <span>Open plan board</span>
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </button>
        </div>
      )}
    </div>
  );
}

/** Shared accessible sentence for the visible state fragments above. */
export function planWorkSentence(context: PlanWorkContext): string {
  const agent = context.agentLabel || 'The agent';
  const task = context.currentTask;
  const head = task ? `${context.planTitle} / ${task.execTaskId} ${task.title}` : context.planTitle;
  switch (context.state) {
    case 'preparing':
      return context.drifted
        ? `${head} · The plan changed. ${agent} is getting ready.`
        : `${head} · ${agent} is getting the plan ready`;
    case 'working':
      return `${head} · ${agent} working`;
    case 'waiting':
      return `${head} · ${agent} needs your input`;
    case 'idle':
      return `${head} · ${agent} is idle`;
    case 'blocked':
      return context.blockedNote
        ? `${head} · Blocked · ${context.blockedNote}`
        : `${head} · Blocked`;
    case 'stopped':
      return `${head} · Agent stopped`;
  }
}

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

function planTokenProps(state: PlanWorkState): {
  label: string;
  color: 'blue' | 'cyan' | 'yellow' | 'red' | 'gray';
} {
  switch (state) {
    case 'working':
      return { label: 'Working', color: 'blue' };
    case 'preparing':
      return { label: 'Preparing', color: 'cyan' };
    case 'waiting':
      return { label: 'Input Needed', color: 'yellow' };
    case 'blocked':
      return { label: 'Blocked', color: 'red' };
    case 'idle':
      return { label: 'Idle', color: 'gray' };
    case 'stopped':
      return { label: 'Stopped', color: 'gray' };
  }
}
