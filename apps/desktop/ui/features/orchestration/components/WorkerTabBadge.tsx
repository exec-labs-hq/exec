/**
 * The parent chat tab's own view of the workers it started.
 *
 * Workers no longer take a tab each in the strip, so this badge is how the
 * person sees that delegated work exists, whether it is moving, and how to
 * reach any one of it. Hover or focus reveals the list; the tab itself keeps
 * its ordinary click behaviour.
 */
import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { OrchestrationGlyph } from '../../../components/icons/index.js';
import { type RunView, type WorkerView } from '../model/contracts.js';
import { orchestrationRunTree } from '../model/tree.js';
import { useRunForParent, useWorkerForConversation } from '../runtime/useOrchestration.js';
import { WorkerDelegationPopover } from './WorkerDelegationPopover.js';

const HOVER_CLOSE_DELAY_MS = 120;

export interface WorkerTabBadgeProps {
  conversationId?: string | null;
  run?: RunView | null;
  onOpenWorker: (worker: WorkerView) => void;
}

export function WorkerTabBadge({
  conversationId,
  run: explicitRun,
  onOpenWorker,
}: WorkerTabBadgeProps): React.JSX.Element | null {
  const parentRun = useRunForParent(conversationId ?? null);
  const asWorker = useWorkerForConversation(conversationId ?? null);
  const run = explicitRun ?? parentRun ?? asWorker?.run ?? null;
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);

  const tree = run ? orchestrationRunTree(run) : null;
  const workerList: WorkerView[] = conversationId
    ? (tree && conversationId === run?.parentConversationId
        ? tree.root.children.map((child) => child.worker)
        : tree
          ? ([...tree.nodesByWorkerId.values()].find((node) => node.worker.conversationId === conversationId)?.children.map((child) => child.worker) ?? [])
          : [])
    : (tree
        ? [...tree.nodesByWorkerId.values()]
            .filter((node) => node.parentWorkerId !== null)
            .map((node) => node.worker)
        : run?.workers.filter((worker) => worker.parentWorkerId !== null || worker.role !== 'orchestrator') ?? run?.workers ?? []);

  if (!run || workerList.length === 0) return null;

  const working = workerList.filter((worker) => isWorking(worker.liveness)).length;
  const attention = workerList.some((worker) => worker.liveness === 'needs_parent');

  // A pointer travelling from the badge to the panel leaves both for a frame.
  // Closing on that gap makes the list impossible to reach.
  const cancelClose = (): void => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const reveal = (): void => {
    cancelClose();
    setOpen(true);
  };
  const scheduleClose = (): void => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS);
  };

  return (
    <>
      <Tooltip content="Delegation status" hasHoverIndication={false}>
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={badgeLabel(workerList.length, working)}
          onMouseEnter={reveal}
          onMouseLeave={scheduleClose}
          onFocus={reveal}
          onBlur={scheduleClose}
          onClick={(event) => {
            event.stopPropagation();
            if (open) setOpen(false);
            else reveal();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              event.stopPropagation();
              setOpen(false);
            }
          }}
          className={
            'relative flex h-6 w-6 shrink-0 self-center items-center justify-center rounded-sm outline-none '
            + 'transition-colors duration-(--duration-fast) focus-visible:outline-none '
            + 'border border-border bg-muted/60 text-muted-foreground interactive-surface hover:text-foreground'
          }
        >
          <Icon icon={OrchestrationGlyph} size="sm" color="inherit" />
          {working > 0 && (
            <span
              aria-hidden="true"
              className="absolute right-0.5 top-0.5 size-1.5 rounded-pill bg-agent"
            />
          )}
          {attention && working === 0 && (
            <span
              aria-hidden="true"
              className="absolute right-0.5 top-0.5 size-1.5 rounded-pill bg-warning"
            />
          )}
          <span className="sr-only">{workerList.length}</span>
        </button>
      </Tooltip>
      <WorkerDelegationPopover
        open={open}
        anchor={triggerRef.current}
        workers={workerList}
        onClose={() => setOpen(false)}
        onOpenWorker={(worker) => {
          setOpen(false);
          onOpenWorker(worker);
        }}
        onMouseEnter={cancelClose}
        onMouseLeave={scheduleClose}
        align="right"
      />
    </>
  );
}

function badgeLabel(count: number, working: number): string {
  const noun = count === 1 ? 'area' : 'areas';
  return working > 0
    ? `${count} direct ${noun}, ${working} working. Show workers`
    : `${count} direct ${noun}. Show workers`;
}

function isWorking(liveness: WorkerView['liveness']): boolean {
  return liveness === 'working' || liveness === 'waiting_for_children' || liveness === 'stopping';
}
