import { useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { RunGlyph, StopGlyph } from '../../../components/icons/index.js';
import { elapsedLabel, isAwaitingHuman, type WorkerView } from '../model/contracts.js';
import {
  rollupLiveness,
  type OrchestrationTreeContext,
} from '../model/tree.js';
import { contextBarSentences } from './context-bar-copy.js';
import { ContextDetailModal } from './ContextDetailModal.js';

export interface OrchestrationContextBarProps {
  context: OrchestrationTreeContext;
  nowMs: number;
  onOpenParent?: () => void;
  onOpenWorker?: (worker: WorkerView) => void;
  onRequestStop?: () => void;
  stopRequestState?: 'idle' | 'checking' | 'error';
  onContinue?: () => void;
  onDismiss?: () => void;
}

/**
 * Modern, sleek orchestration context strip directly below the workspace tabs.
 * Left: Concise ~5-word description (hover reveals full structured modal).
 * Center: Expansive breathing space.
 * Right: Parent link, Astryx status token, and actions/timer.
 */
export function OrchestrationContextBar({
  context,
  nowMs,
  onOpenParent,
  onOpenWorker,
  onRequestStop,
  stopRequestState = 'idle',
  onContinue,
  onDismiss,
}: OrchestrationContextBarProps): React.JSX.Element {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);

  const isLeaf = context.shape === 'leaf';
  const aggregate = isLeaf ? context.node.worker.liveness : rollupLiveness(context.node);
  const paused = !isLeaf && isAwaitingHuman(context.run);
  const { display: displaySentence, full: fullSentence } = contextBarSentences(context);

  const isWorking = isLeaf && (context.node.worker.liveness === 'working' || context.node.worker.liveness === 'starting');
  const elapsed = isWorking ? elapsedLabel(context.node.worker.startedAtMs, nowMs) : null;
  const runElapsed = !isLeaf && context.run.createdAtMs ? elapsedLabel(context.run.createdAtMs, nowMs) : null;
  const showStop = Boolean(onRequestStop && canRequestStop(context.node.worker.liveness));
  const stopActionLabel = showStop ? stopLabel(context) : null;

  const statusProps = isLeaf
    ? workerTokenProps(context.node.worker.liveness)
    : orchestratorTokenProps(context.children.length, aggregate, paused);

  const handleMouseEnter = (): void => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setDetailsOpen(true);
  };

  const handleMouseLeave = (): void => {
    closeTimer.current = window.setTimeout(() => {
      setDetailsOpen(false);
    }, 150);
  };

  return (
    <section
      aria-label="Orchestration context"
      className="flex h-8 w-full shrink-0 items-center justify-between border-b border-border/80 bg-card px-3 text-card-foreground"
    >
      <p role="status" aria-live="polite" className="sr-only">
        {accessibleSentence(context, fullSentence)}
      </p>

      {/* Left side: Crisp ~5-word description button with hover modal */}
      <div className="flex min-w-0 flex-1 items-center pr-6">
        <button
          ref={triggerRef}
          type="button"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onClick={() => setDetailsOpen((prev) => !prev)}
          aria-label="Orchestration details"
          className="group flex max-w-full items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-left transition-colors duration-(--duration-fast) hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span className="truncate text-[12px] font-medium text-foreground tracking-tight transition-colors group-hover:text-primary">
            {displaySentence}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground/60 transition-colors group-hover:text-muted-foreground">
            ▾
          </span>
        </button>

        <ContextDetailModal
          context={context}
          anchor={triggerRef.current}
          open={detailsOpen}
          onClose={() => setDetailsOpen(false)}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onOpenParent={onOpenParent}
          onOpenWorker={onOpenWorker}
        />
      </div>

      {/* Right side: Up-arrow parent button (workers), Astryx Status Token, and Action/Timer */}
      <div className="flex shrink-0 items-center gap-2">
        {context.parent && onOpenParent && (
          <Tooltip content={`Open parent: ${context.parent.worker.title}`} hasHoverIndication={false}>
            <button
              type="button"
              onClick={onOpenParent}
              aria-label={`Open parent ${context.parent.worker.title}`}
              className="flex h-6 w-6 items-center justify-center rounded-sm border border-border/70 bg-muted/40 text-muted-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={RunGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
        )}

        <Token
          size="sm"
          color={statusProps.color}
          label={statusProps.label}
          className="shrink-0 font-medium"
        />

        <ContextAction
          isLeaf={isLeaf}
          paused={paused}
          elapsed={elapsed}
          runElapsed={runElapsed}
          showStop={showStop}
          stopActionLabel={stopActionLabel}
          stopRequestState={stopRequestState}
          onRequestStop={onRequestStop}
          onContinue={onContinue}
        />

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss context"
            className="flex h-6 shrink-0 items-center gap-1 rounded-sm border border-border/70 bg-muted/40 px-2 text-[11.5px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <span>Dismiss</span>
          </button>
        )}
      </div>
    </section>
  );
}

interface ContextActionProps {
  isLeaf: boolean;
  paused: boolean;
  elapsed: string | null;
  runElapsed: string | null;
  showStop: boolean;
  stopActionLabel: string | null;
  stopRequestState: 'idle' | 'checking' | 'error';
  onRequestStop?: () => void;
  onContinue?: () => void;
}

function ContextAction({
  isLeaf, paused, elapsed, runElapsed, showStop, stopActionLabel, stopRequestState, onRequestStop, onContinue,
}: ContextActionProps): React.JSX.Element | null {
  if (showStop && stopActionLabel && onRequestStop) {
    return (
      <button
        type="button"
        onClick={onRequestStop}
        disabled={stopRequestState === 'checking'}
        className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm border border-destructive/30 bg-destructive/10 px-2.5 text-[11.5px] font-medium text-destructive transition-colors duration-(--duration-fast) hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Icon icon={StopGlyph} size="xsm" color="inherit" />
        <span>{stopRequestState === 'checking' ? 'Checking affected work...' : stopRequestState === 'error' ? 'Check affected work again' : stopActionLabel}</span>
      </button>
    );
  }

  if (!isLeaf && paused && onContinue) {
    return (
      <button
        type="button"
        onClick={onContinue}
        className="flex h-6 shrink-0 items-center gap-1.5 rounded-sm border border-warning/40 bg-warning/15 px-2.5 text-[11.5px] font-medium text-warning transition-colors duration-(--duration-fast) hover:bg-warning/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <Icon icon={RunGlyph} size="xsm" color="inherit" />
        <span>Continue</span>
      </button>
    );
  }

  const timer = isLeaf ? elapsed : runElapsed;
  if (timer) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-sm border border-border/50 bg-muted/60 px-2 py-0.5 text-[11px] font-mono font-medium text-muted-foreground">
        <span className="size-1.5 rounded-pill bg-primary animate-pulse" />
        <span>{timer}</span>
      </span>
    );
  }

  return null;
}

function accessibleSentence(context: OrchestrationTreeContext, sentence: string): string {
  const parent = context.parent ? `Parent ${context.parent.worker.title}. ` : '';
  return `${parent}${sentence}.`;
}

function workerTokenProps(liveness: WorkerView['liveness']): { label: string; color: TokenColor } {
  const map: Record<WorkerView['liveness'], { label: string; color: TokenColor }> = {
    ready: { label: 'Ready', color: 'green' },
    working: { label: 'Working', color: 'blue' },
    waiting_for_children: { label: 'Waiting', color: 'blue' },
    needs_parent: { label: 'Review', color: 'yellow' },
    starting: { label: 'Starting', color: 'cyan' },
    queued: { label: 'Queued', color: 'gray' },
    quiet: { label: 'Idle', color: 'gray' },
    stopping: { label: 'Stopping', color: 'yellow' },
    stopped: { label: 'Stopped', color: 'gray' },
    failed: { label: 'Failed', color: 'red' },
  };
  return map[liveness] ?? { label: 'Unknown', color: 'gray' };
}

function orchestratorTokenProps(count: number, aggregate: WorkerView['liveness'], paused: boolean): { label: string; color: TokenColor } {
  if (paused) return { label: 'Paused', color: 'yellow' };
  if (aggregate === 'stopping') return { label: 'Stopping', color: 'yellow' };
  if (aggregate === 'waiting_for_children') return { label: 'Waiting', color: 'blue' };
  const color: TokenColor = aggregate === 'needs_parent' ? 'yellow'
    : (aggregate === 'working' || aggregate === 'starting') ? 'blue'
    : aggregate === 'failed' ? 'red'
    : aggregate === 'ready' ? 'green' : 'default';
  return { label: `${count} Delegated`, color };
}

function canRequestStop(liveness: WorkerView['liveness']): boolean {
  return liveness === 'starting'
    || liveness === 'working'
    || liveness === 'waiting_for_children'
    || liveness === 'needs_parent'
    || liveness === 'quiet';
}

function stopLabel(context: OrchestrationTreeContext): string {
  if (context.node.role === 'worker') return 'Stop worker';
  return context.node.parentWorkerId === null ? 'Stop all work' : 'Stop branch';
}
