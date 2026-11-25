import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { attachOwnerPointerDrag } from './pointer-drag.js';

/** The divider above a docked timeline: dragging it up makes the dock taller, and the owner decides the height. */
export function useDockResize(height: number, containerHeight: number | undefined, onHeightChange?: (next: number, containerHeight?: number) => void) {
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { stopRef.current?.(); }, []);
  return useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    stopRef.current?.();
    const startY = event.clientY;
    stopRef.current = attachOwnerPointerDrag(event.currentTarget.ownerDocument, {
      onMove: (ev) => onHeightChange?.(height + (startY - ev.clientY), containerHeight),
      onEnd: () => { stopRef.current = null; },
    });
  }, [containerHeight, height, onHeightChange]);
}
