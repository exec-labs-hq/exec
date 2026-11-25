import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { AnchoredPopover } from '../../../components/AnchoredPopover.js';
import type { ProcessResources } from '../api/client.js';
import { formatBytes, formatCpu, memoryTone } from '../model/format.js';
import { useProcessResources } from '../runtime/useProcessResources.js';

const TONE = { normal: 'text-muted-foreground', high: 'text-warning', critical: 'text-destructive' } as const;
const NO_USAGE: ProcessResources = { rssBytes: 0, cpuPercent: 0, processCount: 0, top: [] };
const HOVER_CLOSE_MS = 80;

/** Breakdown shown beside the Agent memory row: totals first, then the largest processes. */
function ResourceDetails({
  usage,
  detailsRef,
}: {
  usage: ProcessResources;
  detailsRef: React.RefObject<HTMLDivElement | null>;
}): React.JSX.Element {
  return (
    <div ref={detailsRef} className="flex flex-col gap-2 text-left">
      <dl className="grid grid-cols-3 gap-2 border-b border-border pb-2">
        {[['Memory', formatBytes(usage.rssBytes)], ['CPU', formatCpu(usage.cpuPercent)], ['Processes', String(usage.processCount)]].map(([term, value]) => (
          <div key={term}>
            <dt className="type-hint normal-case tracking-normal text-muted-foreground">{term}</dt>
            <dd className="type-caption font-medium tabular-nums text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {usage.top.length === 0 ? (
        <p className="py-0.5 type-caption text-muted-foreground">No agents are running.</p>
      ) : (
        <ul aria-label="Largest agent processes">
          {usage.top.map((process, index) => (
            <li key={`${process.name}-${index}`} className="flex items-center justify-between gap-3 py-0.5 type-caption">
              <span className="truncate text-foreground">{process.name}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(process.rssBytes)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="border-t border-border pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">
        Agents and the shells and tools they started.
      </p>
    </div>
  );
}

/**
 * What the running agents cost the machine, as a keyboard-operable menu item with the
 * breakdown anchored beside it on hover or click.
 */
export function ResourceSummary({
  panelRef,
}: {
  panelRef?: React.RefObject<HTMLElement | null>;
} = {}): React.JSX.Element {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const anchorRef = useRef<HTMLButtonElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const usage = useProcessResources() ?? NO_USAGE;
  const memory = formatBytes(usage.rssBytes);
  const processes = `${usage.processCount} ${usage.processCount === 1 ? 'process' : 'processes'}`;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current === null) return;
    const win = anchorRef.current?.ownerDocument.defaultView ?? window;
    win.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  const handlePointerEnter = useCallback(() => {
    clearCloseTimer();
    setHovered(true);
  }, [clearCloseTimer]);

  const handlePointerLeave = useCallback(() => {
    clearCloseTimer();
    const win = anchorRef.current?.ownerDocument.defaultView ?? window;
    closeTimerRef.current = win.setTimeout(() => {
      closeTimerRef.current = null;
      setHovered(false);
    }, HOVER_CLOSE_MS);
  }, [clearCloseTimer]);

  const closeBreakdown = useCallback(() => {
    clearCloseTimer();
    setPinned(false);
    setHovered(false);
  }, [clearCloseTimer]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  useLayoutEffect(() => {
    const anchorEl = anchorRef.current;
    if (!anchorEl) return;
    anchorEl.addEventListener('pointerenter', handlePointerEnter);
    anchorEl.addEventListener('pointerleave', handlePointerLeave);
    return () => {
      anchorEl.removeEventListener('pointerenter', handlePointerEnter);
      anchorEl.removeEventListener('pointerleave', handlePointerLeave);
    };
  }, [handlePointerEnter, handlePointerLeave]);

  useLayoutEffect(() => {
    if (!open || !detailsRef.current) {
      if (panelRef) panelRef.current = null;
      return;
    }
    const dialogEl = detailsRef.current.closest<HTMLElement>('[role="dialog"]') ?? detailsRef.current;
    if (panelRef) panelRef.current = dialogEl;
    dialogEl.addEventListener('pointerenter', handlePointerEnter);
    dialogEl.addEventListener('pointerleave', handlePointerLeave);
    return () => {
      dialogEl.removeEventListener('pointerenter', handlePointerEnter);
      dialogEl.removeEventListener('pointerleave', handlePointerLeave);
      if (panelRef) panelRef.current = null;
    };
  }, [handlePointerEnter, handlePointerLeave, open, panelRef]);

  useEffect(() => {
    if (!open) return;
    const win = anchorRef.current?.ownerDocument.defaultView ?? window;
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      closeBreakdown();
      anchorRef.current?.focus();
    };
    win.addEventListener('keydown', onEscape, true);
    return () => win.removeEventListener('keydown', onEscape, true);
  }, [closeBreakdown, open]);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        role="menuitem"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Agent resources, ${memory} memory, ${processes}, ${formatCpu(usage.cpuPercent)} CPU`}
        onClick={() => {
          clearCloseTimer();
          if (!pinned) {
            setPinned(true);
          } else {
            setPinned(false);
            setHovered(false);
          }
        }}
        className="flex h-8 w-full cursor-pointer items-center justify-between gap-3 rounded-sm px-2 text-left type-caption text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span>Agent memory</span>
        <span className={`font-medium tabular-nums ${TONE[memoryTone(usage.rssBytes)]}`}>{memory}</span>
      </button>
      <AnchoredPopover
        open={open}
        anchor={anchorRef}
        label="Agent resources"
        width={224}
        placement="above"
        align="start"
        onClose={closeBreakdown}
        className="z-[95] border-border-strong bg-floating-panel p-3"
      >
        <ResourceDetails usage={usage} detailsRef={detailsRef} />
      </AnchoredPopover>
    </>
  );
}
