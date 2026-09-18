import { useEffect, useRef } from 'react';
import { HarnessIcon } from '../../agents/HarnessIcon.js';

export interface PopoverWorkerItem {
  id: string;
  harnessId: string;
  roleName: string;
  title: string;
  status: 'needs_input' | 'working' | 'idle';
  statusLabel: string;
  conversationId?: string | null;
}

export interface SidebarAgentPopoverProps {
  open: boolean;
  anchorRect: DOMRect | null;
  onClose: () => void;
  workers: PopoverWorkerItem[];
  worktreeName?: string;
  parentGoal?: string;
  onSelectWorker?: (conversationId: string) => void;
}

/**
 * Modern, ultra-sleek Popover matching Astryx tokens.
 * Displays only the clean, compact list of active workers without redundant headers.
 */
export function SidebarAgentPopover({
  open,
  anchorRect,
  onClose,
  workers,
  onSelectWorker,
}: SidebarAgentPopoverProps): React.JSX.Element | null {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent): void => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        onClose();
      }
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
  }, [open, onClose]);

  if (!open || !anchorRect) return null;

  const top = anchorRect.bottom + 4;
  const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - 260));

  return (
    <div
      ref={popoverRef}
      style={{ top: `${top}px`, left: `${left}px` }}
      role="dialog"
      aria-label="Active workers"
      className="fixed z-50 w-64 rounded-card border border-border bg-popover p-1.5 text-popover-foreground shadow-floating animate-in fade-in-0 zoom-in-95 duration-(--duration-fast)"
    >
      {/* Delegated Workers List directly, compact & sleek */}
      <div className="space-y-1">
        {workers.map((worker) => (
          <button
            key={worker.id}
            type="button"
            onClick={() => {
              if (worker.conversationId && onSelectWorker) {
                onSelectWorker(worker.conversationId);
                onClose();
              }
            }}
            className="group/worker flex w-full items-center justify-between rounded-sm border border-border/40 bg-card p-1.5 text-left outline-none transition-colors duration-(--duration-fast) hover:border-border hover:bg-accent/30"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <div className="flex size-3.5 shrink-0 items-center justify-center">
                <HarnessIcon harnessId={worker.harnessId} label={worker.harnessId} size="sm" />
              </div>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-[11px] font-medium text-foreground group-hover/worker:text-foreground">
                  {worker.roleName}
                </span>
                <span className="block truncate text-[10px] text-muted-foreground">
                  {worker.title}
                </span>
              </div>
            </div>

            <div className="shrink-0 pl-1">
              <span className="rounded-sm border border-border/50 bg-muted/40 px-1 py-0.5 text-[9.5px] text-muted-foreground">
                {worker.statusLabel}
              </span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
