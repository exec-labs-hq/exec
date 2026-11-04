import { useEffect } from 'react';

/** Logical pixels relative to the window content, as the native page expects. */
export interface NativePageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Read a rounded rect from the placeholder hole a native page sits over, in CSS pixels.
 * Native converts to logical points with the parent webview's real page zoom, so this must
 * never scale itself.
 */
export function rectOf(element: HTMLElement | null): NativePageRect | null {
  if (!element) return null;
  const bounds = element.getBoundingClientRect();
  const values = [bounds.left, bounds.top, bounds.width, bounds.height];
  if (!values.every(Number.isFinite)) return null;
  return {
    x: Math.round(bounds.left),
    y: Math.round(bounds.top),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  };
}

/**
 * Keep a native page pinned to its placeholder hole while `opened`.
 *
 * A single observer covers pane resize, window resize, and split-handle drags;
 * scroll is coalesced to a frame. Every update is best-effort: a dropped one
 * self-heals on the next frame, so a transient failure never strands the page.
 */
export function useNativePageBounds(
  holeRef: React.RefObject<HTMLElement | null>,
  label: string,
  opened: boolean,
  setBounds: (label: string, rect: NativePageRect) => Promise<unknown>,
): void {
  useEffect(() => {
    const hole = holeRef.current;
    if (!hole || !opened) return;
    let frame = 0;
    const sync = (): void => {
      const rect = rectOf(hole);
      if (rect) void setBounds(label, rect).catch(() => {});
    };
    const schedule = (): void => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync();
      });
    };
    sync();
    const observer = new ResizeObserver(schedule);
    observer.observe(hole);
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, { capture: true });
    };
  }, [holeRef, label, opened, setBounds]);
}
