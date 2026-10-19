import { useEffect, useRef } from 'react';
import {
  SemanticToken,
  type SemanticTokenTone,
} from '../../../components/SemanticToken.js';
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
  parentObjective?: string;
  onSelectWorker?: (conversationId: string) => void;
}

function tokenToneForStatus(status: PopoverWorkerItem['status'], statusLabel: string): SemanticTokenTone {
  if (status === 'needs_input' || statusLabel.toLowerCase().includes('approval')) return 'warning';
  if (status === 'working') return 'active';
  if (statusLabel.toLowerCase() === 'done' || statusLabel.toLowerCase() === 'ready') return 'success';
  return 'neutral';
}

/**
 * Modern, ultra-sleek Popover matching Astryx tokens.
 * Displays clean, compact list of active coding sessions.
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
  const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - 290));

  return (
    <div
      ref={popoverRef}
      style={{ top: `${top}px`, left: `${left}px` }}
      role="dialog"
      aria-label="Active sessions"
      className="fixed z-50 w-72 rounded-card border border-border bg-popover p-1.5 text-popover-foreground shadow-floating animate-in fade-in-0 zoom-in-95 duration-(--duration-fast)"
    >
      {/* Delegated Workers and Coding Sessions List */}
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
            className="group/worker flex w-full items-center justify-between gap-3 rounded-sm border border-border/40 bg-card p-1.5 text-left outline-none transition-colors duration-(--duration-fast) interactive-card"
          >
            <div className="flex min-w-0 items-center gap-2">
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

            <div className="shrink-0 pl-1.5">
              <SemanticToken
                tone={tokenToneForStatus(worker.status, worker.statusLabel)}
                label={worker.statusLabel}
                className="shrink-0 font-medium"
              />
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
