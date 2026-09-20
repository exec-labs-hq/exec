/**
 * The parent chat tab's own view of the workers it started.
 *
 * Workers no longer take a tab each in the strip, so this badge is how the
 * person sees that delegated work exists, whether it is moving, and how to
 * reach any one of it. Hover or focus reveals the list; the tab itself keeps
 * its ordinary click behaviour.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { HarnessIcon } from '../../agents/public.js';
import { livenessLabel, workingCount, type RunView, type WorkerView } from '../model/contracts.js';
import { useRunForParent } from '../runtime/useOrchestration.js';

const HOVER_CLOSE_DELAY_MS = 120;

export function WorkerTabBadge({
  conversationId,
  onOpenWorker,
}: {
  conversationId: string | null;
  onOpenWorker: (worker: WorkerView) => void;
}): React.JSX.Element | null {
  const run = useRunForParent(conversationId);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);
  const panelId = useId();

  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);

  if (!run || run.workers.length === 0) return null;

  const working = workingCount(run);
  const attention = run.workers.some((worker) => worker.liveness === 'needs_parent');

  // A pointer travelling from the badge to the panel leaves both for a frame.
  // Closing on that gap makes the list impossible to reach.
  const cancelClose = (): void => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const reveal = (): void => {
    cancelClose();
    setAnchor(triggerRef.current?.getBoundingClientRect() ?? null);
    setOpen(true);
  };
  const scheduleClose = (): void => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={badgeLabel(run, working)}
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
          'absolute right-7 top-1/2 flex h-5 -translate-y-1/2 items-center gap-1 rounded-sm border px-1 ' +
          'text-[10px] outline-none transition-colors duration-(--duration-fast) ' +
          'focus-visible:ring-1 focus-visible:ring-ring ' +
          (attention
            ? 'border-warning/50 bg-warning/10 text-warning'
            : 'border-border/60 bg-muted/40 text-muted-foreground hover:border-border hover:text-foreground')
        }
      >
        <WorkerProgressGlyph working={working > 0} />
        <span>{run.workers.length}</span>
      </button>
      {/* The strip scrolls horizontally, so the panel is drawn at the document
          root rather than inside a clipping ancestor. */}
      {open && anchor && createPortal(
        <div
          id={panelId}
          role="menu"
          aria-label={`Workers of this chat`}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          style={{
            top: `${anchor.bottom + 4}px`,
            left: `${Math.max(8, Math.min(anchor.left - 120, window.innerWidth - 272))}px`,
          }}
          className="fixed z-50 w-64 rounded-card border border-border bg-popover p-1 text-popover-foreground shadow-floating"
        >
          {run.workers.map((worker) => (
            <button
              key={worker.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenWorker(worker);
              }}
              className="flex w-full items-center gap-2 rounded-sm px-1.5 py-1 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-accent/40 focus-visible:bg-accent/40"
            >
              <HarnessIcon harnessId={worker.harnessId} label="" size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11.5px] text-foreground">{worker.roleName}</span>
                <span className="block truncate text-[10px] text-muted-foreground">{worker.title}</span>
              </span>
              <span className={'shrink-0 text-[10px] ' + workerTone(worker)}>{livenessLabel(worker)}</span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

function badgeLabel(run: RunView, working: number): string {
  const count = run.workers.length;
  const noun = count === 1 ? 'worker' : 'workers';
  return working > 0
    ? `${count} ${noun}, ${working} working. Show workers`
    : `${count} ${noun}. Show workers`;
}

function workerTone(worker: WorkerView): string {
  switch (worker.liveness) {
    case 'needs_parent': return 'text-warning';
    case 'ready': return 'text-success';
    case 'stopped':
    case 'failed': return 'text-danger';
    default: return 'text-muted-foreground';
  }
}

/** A turning ring while work is moving, a resting ring when it is not. */
function WorkerProgressGlyph({ working }: { working: boolean }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      className={'size-2.5 shrink-0 ' + (working ? 'animate-spin' : '')}
      fill="none"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" strokeOpacity="0.25" />
      {working && (
        <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      )}
    </svg>
  );
}
