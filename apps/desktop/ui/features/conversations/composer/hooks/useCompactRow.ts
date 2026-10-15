import { useLayoutEffect, useState, type RefObject } from 'react';

/** Below this the docked composer is beside a split pane and its pickers show an icon only. */
export const COMPACT_ROW_WIDTH = 560;

/**
 * Whether the row is too narrow for text labels. Derived from the row's own width only, and a compact row is
 * exactly as wide as a full one, so the result never feeds back into the measurement.
 */
export function useCompactRow(ref: RefObject<HTMLElement | null>): boolean {
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setCompact(entry.contentRect.width < COMPACT_ROW_WIDTH);
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [ref]);
  return compact;
}
