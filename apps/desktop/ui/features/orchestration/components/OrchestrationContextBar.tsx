import { useEffect, useRef, useState } from 'react';
import { ChevronDown, CornerLeftUp, X } from 'lucide-react';
import { Button, type ButtonProps } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';

import { cleanSessionTitle } from '../../../entities/workspace-tab/model/session-title.js';
import { HarnessIcon } from '../../agents/public.js';
import { isAwaitingHuman, type WorkerView } from '../model/contracts.js';
import type { OrchestrationTreeContext } from '../model/tree.js';
import { AgentLogos } from './AgentLogos.js';
import { contextBarSummary } from './context-bar-copy.js';
import { ContextDetailModal } from './ContextDetailModal.js';
import { ContextStatusIcons, contextStatusLabel } from './ContextStatusIcons.js';

/**
 * Every control in the strip is 18px tall inside a 24px strip, so the whole row shares one baseline.
 * Bordered controls carry the same hairline, so none reads as plain text.
 */
const CONTROL = 'h-6 min-h-0 py-0 type-caption leading-none';
const BORDERED = `${CONTROL} border border-border px-2`;
const BORDERED_ICON = `${CONTROL} w-6 border border-border px-0`;
const PLAIN_ICON = `${CONTROL} w-6 px-0`;

export interface OrchestrationContextBarProps {
  context: OrchestrationTreeContext;
  onOpenParent?: () => void;
  onRequestStop?: () => void;
  stopRequestState?: 'idle' | 'checking' | 'error';
  onContinue?: () => void;
  onDismiss?: () => void;
  /** Opens the agents panel. Where the bar leads other agents, its summary is the button for it. */
  onView?: (anchor: HTMLElement) => void;
  viewOpen?: boolean;
}

/**
 * The orchestration context strip directly below the workspace tabs, one row, the same for the
 * chat that leads and for every agent it started.
 * Left: the way back to the parent, then this tab's name. Right: the actions that apply, then one
 * trigger - who is involved, the state to notice, a chevron - fused to the close button. The
 * trigger opens the agents panel for a lead, and the worker's full report for a worker.
 */
export function OrchestrationContextBar({
  context,
  onOpenParent,
  onRequestStop,
  stopRequestState = 'idle',
  onContinue,
  onDismiss,
  onView,
  viewOpen = false,
}: OrchestrationContextBarProps): React.JSX.Element {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);

  const isLeaf = context.shape === 'leaf';
  const { text } = contextBarSummary(context);
  const showStop = Boolean(onRequestStop && canRequestStop(context.node.worker.liveness));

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

  const triggerProps: Partial<ButtonProps> = isLeaf
    ? {
      children: <HarnessIcon harnessId={context.node.worker.harnessId} label="" size="md" />,
      onMouseEnter: handleMouseEnter,
      onMouseLeave: handleMouseLeave,
      onClick: () => setDetailsOpen((prev) => !prev),
      'aria-haspopup': 'dialog',
      'aria-expanded': detailsOpen,
    }
    : {
      children: <AgentLogos workers={context.children.map((child) => child.worker)} />,
      onClick: (event) => onView?.(event.currentTarget),
      isDisabled: !onView,
      'aria-haspopup': 'dialog',
      'aria-expanded': viewOpen,
    };

  const tabName = cleanSessionTitle(context.node.worker.title || context.run.parentTitle);
  const parentName = context.parent ? cleanSessionTitle(context.parent.worker.title || context.run.parentTitle) : '';
  const trigger = (
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        className={`${CONTROL} min-w-0 px-1`}
        label={`${tabName}. ${contextStatusLabel(context)}. ${isLeaf ? 'Show task details' : 'Show agents'}`}
        endContent={<span className="inline-flex shrink-0 items-center gap-1.5">
          <ContextStatusIcons context={context} />
          <ChevronDown aria-hidden="true" className={`size-3 text-muted-foreground transition-transform duration-(--duration-fast) ${(isLeaf ? detailsOpen : viewOpen) ? 'rotate-180' : ''}`} strokeWidth={1.5} />
        </span>}
        {...triggerProps}
      />
  );

  return (
    <section
      aria-label="Orchestration context"
      className="flex h-8 w-full shrink-0 items-center gap-1.5 border-b border-border bg-background px-2 text-foreground"
    >
      <p role="status" aria-live="polite" className="sr-only">
        {`${parentName ? `Parent ${parentName}. ` : ''}${text}. ${contextStatusLabel(context)}.`}
      </p>

      {context.parent && onOpenParent && (
        <IconButton
          label={`Open parent ${parentName}`}
          tooltip={`Open parent: ${parentName}`}
          icon={<CornerLeftUp aria-hidden="true" className="size-3.5" strokeWidth={1.5} />}
          variant="secondary"
          size="sm"
          className={BORDERED_ICON}
          onClick={onOpenParent}
        />
      )}

      <span title={tabName} className="min-w-0 flex-1 truncate px-1 type-caption text-foreground">{tabName}</span>

      {isLeaf && (
        <ContextDetailModal
          context={context}
          anchor={triggerRef.current}
          open={detailsOpen}
          onClose={() => setDetailsOpen(false)}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onOpenParent={onOpenParent}
        />
      )}

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {showStop && onRequestStop ? (
          <Button
            label={stopRequestLabel(context, stopRequestState)}
            variant="secondary"
            size="sm"
            isDisabled={stopRequestState === 'checking'}
            className={BORDERED}
            onClick={onRequestStop}
          />
        ) : (
          !isLeaf && isAwaitingHuman(context.run) && onContinue && (
            <Button label="Continue" variant="primary" size="sm" className={`${CONTROL} px-2`} onClick={onContinue} />
          )
        )}

        <div className="flex shrink-0 items-center">
          {trigger}

          {onDismiss && (
            <IconButton
              label="Dismiss context"
              tooltip="Dismiss"
              icon={<X aria-hidden="true" className="size-3" strokeWidth={1.5} />}
              variant="ghost"
              size="sm"
              className={PLAIN_ICON}
              onClick={onDismiss}
            />
          )}
        </div>
      </div>
    </section>
  );
}

function canRequestStop(liveness: WorkerView['liveness']): boolean {
  return liveness === 'starting'
    || liveness === 'working'
    || liveness === 'waiting_for_children'
    || liveness === 'needs_parent'
    || liveness === 'quiet';
}

function stopRequestLabel(context: OrchestrationTreeContext, state: 'idle' | 'checking' | 'error'): string {
  if (state === 'checking') return 'Checking affected work...';
  if (state === 'error') return 'Check affected work again';
  if (context.node.role === 'worker') return 'Stop worker';
  return context.node.parentWorkerId === null ? 'Stop all work' : 'Stop branch';
}
