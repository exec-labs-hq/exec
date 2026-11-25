import { useEffect, useRef, type RefObject } from 'react';

export interface UseTimelineKeysOptions {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly enabled?: boolean;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (delta: number) => void;
  readonly onShuttle?: (direction: -1 | 0 | 1) => void;
  readonly onSplit?: () => void;
  readonly onMarkRange?: ((edge: 'start' | 'end') => void) | undefined;
  readonly onDelete?: (ripple: boolean) => void;
  readonly onDuplicate?: () => void;
  readonly onZoomStep?: (factor: number) => void;
  readonly onZoomFit?: () => void;
  readonly onToggleRipple?: () => void;
  readonly onToggleSnap?: () => void;
  readonly onToggleExpanded?: () => void;
  readonly onOpenInspector?: () => void;
  readonly onSeekBoundary?: (edge: 'start' | 'end') => void;
  readonly onNavigateClip?: (direction: -1 | 1) => void;
  readonly onClearSelection?: () => void;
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
 * Binds timeline editing and transport shortcuts to `container.ownerDocument`,
 * storing the exact `Document` reference at attach time for clean multi-window teardown (Law 3).
 * Never fires when focus is outside `containerRef` or inside an editable input.
 */
export function useTimelineKeys(options: UseTimelineKeysOptions): void {
  const { containerRef, enabled = true } = options;
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || !container) return;
    const ownerDoc = container.ownerDocument;
    if (!ownerDoc) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const active = ownerDoc.activeElement;
      const targetNode = event.target as Node | null;
      const insideDock =
        (active !== null && container.contains(active)) ||
        (targetNode !== null && container.contains(targetNode));
      if (!insideDock || isEditableTarget(event.target)) return;

      const cur = latest.current;
      const cmd = event.metaKey || event.ctrlKey;
      const key = event.key;
      const lower = key.toLowerCase();

      if (cmd && !event.altKey) {
        if (!event.shiftKey && lower === 'd' && cur.onDuplicate) {
          event.preventDefault();
          event.stopPropagation();
          cur.onDuplicate();
        } else if ((key === '=' || key === '+') && cur.onZoomStep) {
          event.preventDefault();
          event.stopPropagation();
          cur.onZoomStep(1.25);
        } else if ((key === '-' || key === '_') && cur.onZoomStep) {
          event.preventDefault();
          event.stopPropagation();
          cur.onZoomStep(0.8);
        }
        return;
      }

      if (event.altKey) return;

      if (key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        cur.onTogglePlay();
      } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        const dir = key === 'ArrowRight' ? 1 : -1;
        cur.onStepFrames(dir * (event.shiftKey ? 10 : 1));
      } else if ((key === 'ArrowUp' || key === 'ArrowDown') && cur.onNavigateClip) {
        event.preventDefault();
        event.stopPropagation();
        cur.onNavigateClip(key === 'ArrowDown' ? 1 : -1);
      } else if ((key === 'Home' || key === 'End') && cur.onSeekBoundary) {
        event.preventDefault();
        event.stopPropagation();
        cur.onSeekBoundary(key === 'Home' ? 'start' : 'end');
      } else if ((key === 'Delete' || key === 'Backspace') && cur.onDelete) {
        event.preventDefault();
        event.stopPropagation();
        cur.onDelete(event.shiftKey);
      } else if (!event.shiftKey && lower === 's' && cur.onSplit) {
        event.preventDefault();
        event.stopPropagation();
        cur.onSplit();
      } else if (!event.shiftKey && (lower === 'i' || lower === 'o') && cur.onMarkRange) {
        event.preventDefault();
        event.stopPropagation();
        cur.onMarkRange(lower === 'i' ? 'start' : 'end');
      } else if (!event.shiftKey && (lower === 'j' || lower === 'k' || lower === 'l') && cur.onShuttle) {
        event.preventDefault();
        event.stopPropagation();
        cur.onShuttle(lower === 'j' ? -1 : lower === 'k' ? 0 : 1);
      } else if ((key === '+' || key === '=') && cur.onZoomStep) {
        event.preventDefault();
        event.stopPropagation();
        cur.onZoomStep(1.25);
      } else if ((key === '-' || key === '_') && cur.onZoomStep) {
        event.preventDefault();
        event.stopPropagation();
        cur.onZoomStep(0.8);
      } else if (event.shiftKey && lower === 'z' && cur.onZoomFit) {
        event.preventDefault();
        event.stopPropagation();
        cur.onZoomFit();
      } else if (event.shiftKey && lower === 't' && cur.onToggleExpanded) {
        event.preventDefault();
        event.stopPropagation();
        cur.onToggleExpanded();
      } else if (!event.shiftKey && key === 'Enter' && cur.onOpenInspector) {
        cur.onOpenInspector();
      } else if (!event.shiftKey && lower === 'r' && cur.onToggleRipple) {
        event.preventDefault();
        event.stopPropagation();
        cur.onToggleRipple();
      } else if (!event.shiftKey && lower === 'n' && cur.onToggleSnap) {
        event.preventDefault();
        event.stopPropagation();
        cur.onToggleSnap();
      } else if (key === 'Escape' && cur.onClearSelection) {
        event.preventDefault();
        event.stopPropagation();
        cur.onClearSelection();
      }
    };

    ownerDoc.addEventListener('keydown', onKeyDown);
    return () => {
      ownerDoc.removeEventListener('keydown', onKeyDown);
    };
  }, [containerRef, enabled]);
}
