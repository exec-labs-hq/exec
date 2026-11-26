import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * True while the element is measurably narrower than `limitPx`. It stays false until the element has a
 * real width, so an unmeasured element keeps the full layout instead of flashing the compact one.
 */
export function useBelowWidth(ref: RefObject<HTMLElement | null>, limitPx: number): boolean {
  const [below, setBelow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      setBelow(width > 0 && width < limitPx);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, limitPx]);
  return below;
}
