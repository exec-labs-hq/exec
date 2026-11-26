import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

import { HarnessIcon } from '../../agents/public.js';
import type { WorkerView } from '../model/contracts.js';
import { WorkerStatusGlyph } from './WorkerStatusGlyph.js';

export interface WorkerListPopoverProps {
  workers: readonly WorkerView[];
  anchor: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  onOpenWorker: (worker: WorkerView) => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  align?: 'left' | 'right';
  className?: string;
}

/**
 * Floating worker-list popover matching the top tab strip worker badge.
 * Displays all delegated workers with their harness icons, role names, and Astryx status tokens.
 */
export function WorkerListPopover({
  workers,
  anchor,
  open,
  onClose,
  onOpenWorker,
  onMouseEnter,
  onMouseLeave,
  align = 'right',
  className = '',
}: WorkerListPopoverProps): React.JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open || !anchor) return;
    const doc = anchor.ownerDocument;
    const win = doc.defaultView ?? window;

    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchor.contains(target)) {
        return;
      }
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };

    const handleResize = (): void => onClose();

    doc.addEventListener('pointerdown', handlePointerDown);
    doc.addEventListener('keydown', handleKeyDown);
    win.addEventListener('resize', handleResize);
    return () => {
      doc.removeEventListener('pointerdown', handlePointerDown);
      doc.removeEventListener('keydown', handleKeyDown);
      win.removeEventListener('resize', handleResize);
    };
  }, [open, anchor, onClose]);

  if (!open || !anchor) return null;

  const doc = anchor.ownerDocument;
  const win = doc.defaultView ?? window;
  const rect = anchor.getBoundingClientRect();
  const width = 280;
  let left = align === 'right' ? rect.right - width : rect.left;

  // Keep within viewport boundaries
  left = Math.max(8, Math.min(left, win.innerWidth - width - 8));
  const top = rect.bottom + 6;

  return createPortal(
    <div
      ref={panelRef}
      id={panelId}
      role="menu"
      aria-label="Delegated workers"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{ top: `${top}px`, left: `${left}px` }}
      className={`fixed z-50 flex w-[280px] flex-col gap-0.5 rounded-card border border-border bg-popover p-1.5 text-popover-foreground shadow-floating animate-in fade-in zoom-in-95 duration-(--duration-fast) ${className}`}
    >
      <div className="flex items-center justify-between border-b border-border/50 px-2 py-1 text-[11px] font-medium text-muted-foreground">
        <span>Delegated workers</span>
        <span className="rounded-pill bg-muted/60 px-1.5 py-0.2 font-mono text-[10px] text-muted-foreground">
          {workers.length} {workers.length === 1 ? 'agent' : 'agents'}
        </span>
      </div>
      <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto pr-0.5 pt-1">
        {workers.map((worker) => (
          <button
            key={worker.id}
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              onOpenWorker(worker);
            }}
            className="group flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left outline-none transition-colors duration-(--duration-fast) interactive-surface "
          >
            <HarnessIcon harnessId={worker.harnessId} label="" size="sm" />
            <div className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium text-foreground transition-colors group-hover:text-foreground">
                {worker.title}
              </span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {worker.roleName || worker.role}
              </span>
            </div>
            <WorkerStatusGlyph worker={worker} />
          </button>
        ))}
        {workers.length === 0 && (
          <div className="px-3 py-4 text-center text-[12px] text-muted-foreground">
            No delegated workers
          </div>
        )}
      </div>
    </div>,
    doc.body,
  );
}
