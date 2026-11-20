import { useEffect, useRef, type RefObject } from 'react';

export interface UseTimelineKeysOptions {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly enabled?: boolean;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (delta: number) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function') {
    return el.closest('input, textarea, select, [role="textbox"]') !== null;
  }
  return false;
}

/**
 * Binds timeline transport keys (`Space`, `ArrowLeft`, `ArrowRight`) to `container.ownerDocument`,
 * storing the exact `Document` reference at attach time for clean multi-window teardown (Law 3).
 */
export function useTimelineKeys({
  containerRef,
  enabled = true,
  onTogglePlay,
  onStepFrames,
}: UseTimelineKeysOptions): void {
  const latest = useRef({ onTogglePlay, onStepFrames });
  latest.current = { onTogglePlay, onStepFrames };

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return;
    const ownerDoc = container.ownerDocument;
    if (!ownerDoc) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const active = ownerDoc.activeElement;
      const targetNode = event.target as Node | null;
      const insideDock =
        (active !== null && container.contains(active)) ||
        (targetNode !== null && container.contains(targetNode));
      if (!insideDock || isEditableTarget(event.target)) return;

      if (event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        latest.current.onTogglePlay();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        const dir = event.key === 'ArrowRight' ? 1 : -1;
        latest.current.onStepFrames(dir * (event.shiftKey ? 10 : 1));
      }
    };

    ownerDoc.addEventListener('keydown', onKeyDown);
    return () => {
      ownerDoc.removeEventListener('keydown', onKeyDown);
    };
  }, [containerRef, enabled]);
}
