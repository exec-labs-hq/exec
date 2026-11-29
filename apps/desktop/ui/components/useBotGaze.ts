import { useEffect, type RefObject } from 'react';

/** Farthest the eyes travel inside the visor, in the avatar's own 32-unit space. */
const REACH = 1.8;
/** Pointer distance, in CSS px, at which the eyes reach their full travel. */
const FULL_AT = 160;
/** A long list is paged; this bounds the work of one frame regardless. */
const MAX_AVATARS = 64;
const SELECTOR = '.bot-avatar[data-lively]';

/** Where the eyes of an avatar centred at (cx, cy) look for a pointer at (x, y). Pure, for tests. */
export function gazeFor(cx: number, cy: number, x: number, y: number): { x: number; y: number } {
  const dx = x - cx;
  const dy = y - cy;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return { x: 0, y: 0 };
  const reach = REACH * Math.min(1, distance / FULL_AT);
  return { x: (dx / distance) * reach, y: (dy / distance) * reach * 0.7 };
}

function aim(avatars: Iterable<SVGElement>, point: { x: number; y: number } | null): void {
  let count = 0;
  for (const avatar of avatars) {
    if (count++ >= MAX_AVATARS) break;
    if (point === null) {
      avatar.style.removeProperty('--gaze-x');
      avatar.style.removeProperty('--gaze-y');
      continue;
    }
    const box = avatar.getBoundingClientRect();
    const gaze = gazeFor(box.left + box.width / 2, box.top + box.height / 2, point.x, point.y);
    avatar.style.setProperty('--gaze-x', `${gaze.x.toFixed(2)}px`);
    avatar.style.setProperty('--gaze-y', `${gaze.y.toFixed(2)}px`);
  }
}

/**
 * Lively bot avatars inside `root`, or anywhere in the document without one, follow the pointer
 * anywhere in the window. One listener for the whole window and at most one frame per pointer
 * move; nothing runs while the pointer is still, and nothing is attached under reduced motion.
 */
export function useBotGaze(root?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = root ? root.current : globalThis.document?.documentElement;
    const view = element?.ownerDocument.defaultView;
    if (!element || !view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const doc = element.ownerDocument;
    let frame = 0;
    let point: { x: number; y: number } | null = null;
    const avatars = (): Iterable<SVGElement> => element.querySelectorAll<SVGElement>(SELECTOR);
    const flush = (): void => {
      frame = 0;
      aim(avatars(), point);
    };
    const schedule = (): void => {
      if (frame === 0) frame = view.requestAnimationFrame(flush);
    };
    const move = (event: PointerEvent): void => {
      point = { x: event.clientX, y: event.clientY };
      schedule();
    };
    const rest = (): void => {
      point = null;
      schedule();
    };
    doc.addEventListener('pointermove', move, { passive: true });
    doc.documentElement.addEventListener('pointerleave', rest);
    view.addEventListener('blur', rest);
    return () => {
      doc.removeEventListener('pointermove', move);
      doc.documentElement.removeEventListener('pointerleave', rest);
      view.removeEventListener('blur', rest);
      if (frame !== 0) view.cancelAnimationFrame(frame);
    };
  }, [root]);
}
