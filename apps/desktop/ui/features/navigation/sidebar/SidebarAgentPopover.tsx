import { useEffect, useRef, type RefObject } from 'react';
import type { PopoverSessionItem } from './model/worktree-activity.js';
import { SidebarSessionSummary } from './SidebarSessionSummary.js';

export interface SidebarAgentPopoverProps {
  open: boolean;
  anchorRect: DOMRect | null;
  /** The control that toggles this popover. Pressing it is not an outside press: it closes the popover itself. */
  triggerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** At most eight sessions, the most pressing first. */
  sessions: PopoverSessionItem[];
  /** Every session of the workspace, shown as `Show all` when it exceeds the rows. */
  total: number;
  onSelectSession?: (session: PopoverSessionItem) => void;
  onShowAll?: () => void;
}

/** The real session list of one workspace, compact and bounded. */
export function SidebarAgentPopover({
  open,
  anchorRect,
  triggerRef,
  onClose,
  sessions,
  total,
  onSelectSession,
  onShowAll,
}: SidebarAgentPopoverProps): React.JSX.Element | null {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node;
      // Closing here as well would let the trigger's own click reopen the popover.
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose, triggerRef]);

  if (!open || !anchorRect) return null;

  const top = anchorRect.bottom + 4;
  const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - 290));

  return (
    <div
      ref={popoverRef}
      style={{ top: `${top}px`, left: `${left}px` }}
      role="dialog"
      aria-label="Sessions"
      className="fixed z-50 w-72 rounded-card border border-border bg-popover p-1.5 text-popover-foreground shadow-floating animate-in fade-in-0 zoom-in-95 duration-(--duration-fast)"
    >
      <ul className="space-y-1">
        {sessions.slice(0, 8).map((session) => (
          <li key={session.id}>
            <button
              type="button"
              onClick={() => {
                onSelectSession?.(session);
                onClose();
              }}
              className="group/session flex w-full items-center justify-between gap-3 rounded-sm border border-border/40 bg-card p-1.5 text-left outline-none transition-colors duration-(--duration-fast) interactive-card"
            >
              <SidebarSessionSummary session={session} />
            </button>
          </li>
        ))}
      </ul>
      {total > 8 && (
        <button
          type="button"
          onClick={() => {
            onShowAll?.();
            onClose();
          }}
          className="mt-1 w-full rounded-sm px-1.5 py-1 text-left type-hint normal-case tracking-normal text-muted-foreground interactive-surface hover:text-foreground"
        >
          Show all {total}
        </button>
      )}
    </div>
  );
}
