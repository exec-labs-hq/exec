import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@astryxdesign/core/Icon';
import { Token } from '@astryxdesign/core/Token';

import {
  OrchestrationGlyph,
  RunGlyph,
} from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import type { WorkerView } from '../model/contracts.js';
import type { OrchestrationTreeContext } from '../model/tree.js';
import { treeLivenessLabel } from '../model/tree.js';

export interface ContextDetailModalProps {
  context: OrchestrationTreeContext;
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onOpenParent?: () => void;
  onOpenWorker?: (worker: WorkerView) => void;
}

/**
 * Structured detail popover displayed on hover or click of the context bar headline.
 * Displays full, untruncated status reports, parent linkages, and child breakdowns.
 */
export function ContextDetailModal({
  context,
  anchor,
  open,
  onClose,
  onMouseEnter,
  onMouseLeave,
  onOpenParent,
  onOpenWorker,
}: ContextDetailModalProps): React.JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !anchor?.contains(target)) onClose();
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, anchor, onClose]);

  if (!open || !anchor) return null;

  const rect = anchor.getBoundingClientRect();
  const width = 420;
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
  const top = rect.bottom + 6;

  return createPortal(
    <div
      ref={panelRef}
      id={panelId}
      role="dialog"
      aria-label="Orchestration detail"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{ top: `${top}px`, left: `${left}px` }}
      className="fixed z-50 flex w-[420px] flex-col gap-2.5 rounded-card border border-border bg-popover p-3 text-popover-foreground shadow-floating animate-in fade-in zoom-in-95 duration-(--duration-fast)"
    >
      {context.shape === 'leaf' ? (
        <WorkerDetailContent context={context} worker={context.node.worker} onOpenParent={onOpenParent} />
      ) : (
        <OrchestratorDetailContent context={context} onOpenWorker={onOpenWorker} />
      )}
    </div>,
    document.body,
  );
}

function WorkerDetailContent({
  context,
  worker,
  onOpenParent,
}: {
  context: OrchestrationTreeContext;
  worker: WorkerView;
  onOpenParent?: () => void;
}): React.JSX.Element {
  const tokenProps = livenessTokenProps(worker.liveness);
  const fullDescription =
    worker.latestReport ||
    worker.task ||
    worker.lastActivity ||
    context.node.headline ||
    worker.headline ||
    'No additional activity reported.';

  return (
    <div className="flex flex-col gap-2.5">
      {/* Header: Harness icon, Title, Role, Up-arrow to parent, and Status Token */}
      <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <HarnessIcon harnessId={worker.harnessId} label="" size="sm" />
          <div className="min-w-0">
            <h3 className="truncate text-[12.5px] font-semibold text-foreground leading-tight">
              {worker.title}
            </h3>
            <span className="truncate text-[11px] text-muted-foreground">
              {worker.roleName || worker.role}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {context.parent && (
            <button
              type="button"
              onClick={onOpenParent}
              title={`Open parent ${context.parent.worker.title}`}
              aria-label={`Open parent ${context.parent.worker.title}`}
              className="flex h-6 w-6 items-center justify-center rounded-sm border border-border/70 bg-muted/40 text-muted-foreground transition-colors duration-(--duration-fast) hover:border-border-strong interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={RunGlyph} size="xsm" color="inherit" />
            </button>
          )}
          <Token
            size="sm"
            color={tokenProps.color}
            label={tokenProps.label}
            className="shrink-0 font-medium"
          />
        </div>
      </div>

      {/* Full Un-truncated Report / Objective Block */}
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-muted-foreground">
          Current objective
        </span>
        <div className="exec-scrollable max-h-56 overflow-y-auto rounded-sm border border-border/60 bg-muted/35 p-2.5 text-[12px] leading-relaxed text-foreground whitespace-pre-wrap select-text">
          {fullDescription}
        </div>
      </div>
    </div>
  );
}

function OrchestratorDetailContent({
  context,
  onOpenWorker,
}: {
  context: OrchestrationTreeContext;
  onOpenWorker?: (worker: WorkerView) => void;
}): React.JSX.Element {
  const orchestrator = context.node.worker;
  const tokenProps = livenessTokenProps(orchestrator.liveness);
  const fullObjective =
    orchestrator.latestReport ||
    orchestrator.task ||
    orchestrator.lastActivity ||
    orchestrator.headline ||
    context.node.headline ||
    'No objective or report available.';

  return (
    <div className="flex flex-col gap-2.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex size-6 items-center justify-center rounded-sm bg-primary/10 text-primary">
            <Icon icon={OrchestrationGlyph} size="xsm" color="inherit" />
          </div>
          <div className="min-w-0">
            <h3 className="truncate text-[12.5px] font-semibold text-foreground leading-tight">
              {orchestrator.title}
            </h3>
            <span className="truncate text-[11px] text-muted-foreground">
              Master orchestrator
            </span>
          </div>
        </div>
        <Token
          size="sm"
          color={tokenProps.color}
          label={tokenProps.label === 'Stopping' || tokenProps.label === 'Waiting'
            ? tokenProps.label
            : `${context.children.length} Delegated`}
          className="shrink-0 font-medium"
        />
      </div>

      {/* Orchestration objective if available */}
      {fullObjective && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            Current objective
          </span>
          <div className="exec-scrollable max-h-56 overflow-y-auto rounded-sm border border-border/60 bg-muted/35 p-2.5 text-[12px] leading-relaxed text-foreground whitespace-pre-wrap select-text">
            {fullObjective}
          </div>
        </div>
      )}

      {/* Delegated Workers List with Token component */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
          <span>Delegated workers</span>
          <span className="font-mono text-[11px]">{context.children.length} Tasks</span>
        </div>
        <div className="flex max-h-52 flex-col gap-1 overflow-y-auto pr-0.5">
          {context.children.map((child) => {
            const childToken = livenessTokenProps(child.worker.liveness);
            const childHeadline = child.headline || child.worker.headline || child.worker.lastActivity || treeLivenessLabel(child.worker.liveness);
            return (
              <div
                key={child.worker.id}
                onClick={() => onOpenWorker?.(child.worker)}
                className="group flex flex-col gap-1 rounded-sm border border-border/50 bg-card/60 p-2 text-left transition-colors duration-(--duration-fast) hover:border-border-strong interactive-surface cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <HarnessIcon harnessId={child.worker.harnessId} label="" size="sm" />
                    <span className="truncate text-[11.5px] font-medium text-foreground transition-colors group-hover:text-primary">
                      {child.worker.title}
                    </span>
                  </div>
                  <Token
                    size="sm"
                    color={childToken.color}
                    label={childToken.label}
                    className="shrink-0 font-medium"
                  />
                </div>
                <p className="truncate text-[11px] text-muted-foreground pl-5.5">
                  {childHeadline}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function livenessTokenProps(liveness: WorkerView['liveness']): {
  label: string;
  color: 'green' | 'blue' | 'yellow' | 'red' | 'cyan' | 'gray' | 'default';
} {
  const map: Record<WorkerView['liveness'], { label: string; color: 'green' | 'blue' | 'yellow' | 'red' | 'cyan' | 'gray' }> = {
    ready: { label: 'Done', color: 'green' },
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
