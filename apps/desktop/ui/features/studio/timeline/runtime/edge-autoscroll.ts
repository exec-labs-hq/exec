import { HEADER_COLUMN_WIDTH, RULER_HEIGHT } from '../model/layout.js';
import { edgeScrollStep } from '../model/extent.js';

export interface EdgeAutoScroll {
  /** The pointer moved; starts scrolling when it is near an edge of the lanes. */
  readonly update: (clientX: number, clientY: number) => void;
  readonly stop: () => void;
}

/**
 * Scrolls the lanes by itself while a drag holds the pointer near an edge, one animation frame at a time, so a
 * clip can be carried past the visible part of the timeline. `onScrolled` lets the drag recompute for the new offset.
 */
export function createEdgeAutoScroll(win: Window, scroller: () => HTMLElement | null, onScrolled: () => void): EdgeAutoScroll {
  let frame = 0;
  let x = 0;
  let y = 0;
  const tick = () => {
    frame = 0;
    const el = scroller();
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dx = edgeScrollStep(x, rect.left + HEADER_COLUMN_WIDTH, rect.right);
    const dy = edgeScrollStep(y, rect.top + RULER_HEIGHT, rect.bottom);
    if (dx === 0 && dy === 0) return;
    const [left, top] = [el.scrollLeft, el.scrollTop];
    el.scrollLeft += dx;
    el.scrollTop += dy;
    if (el.scrollLeft !== left || el.scrollTop !== top) onScrolled();
    frame = win.requestAnimationFrame(tick);
  };
  return {
    update(clientX, clientY) {
      x = clientX;
      y = clientY;
      if (!frame) frame = win.requestAnimationFrame(tick);
    },
    stop() {
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
