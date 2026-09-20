/** Final Plan editor reading-position ownership.
 * Return to where you were in a plan.
 *
 * Reopening a long plan at the title, every time, means scrolling back to the
 * section you were working in before you can do anything. The position is
 * remembered per plan, locally, and restored once the document has content.
 *
 * Three bounds keep this from becoming a liability:
 *
 *   - it is `localStorage` only. Nothing is sent to the API and nothing is
 *     written to `plan.md`, because where one person scrolled to on one machine
 *     is not a property of the plan.
 *   - the key space is capped. An unbounded map keyed by plan id is a slow leak
 *     that nobody notices until it is large, so the oldest entries are evicted.
 *   - restoring is one-shot per plan. A restore that re-ran on every render
 *     would fight the person's own scrolling.
 */
import { useCallback, useEffect, useRef } from "react";

const STORAGE_KEY = "exec.plan.reading";

/** Plans remembered before the oldest is dropped. */
const MAX_PLANS = 50;

/** Positions below this are indistinguishable from the top. */
const MIN_MEANINGFUL_SCROLL = 24;

/** How long scrolling must be quiet before the position is written. */
const WRITE_DEBOUNCE_MS = 400;

type Positions = Record<string, number>;

function read(): Positions {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    // Values are filtered on read rather than trusted: this key is editable by
    // anyone with devtools, and a string here would become `scrollTop = NaN`.
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        ([, value]) => typeof value === "number" && Number.isFinite(value) && value >= 0,
      ),
    ) as Positions;
  } catch {
    return {};
  }
}

function write(planId: string, top: number): void {
  try {
    const positions = read();
    // Re-inserting moves the key to the end, which makes insertion order a
    // usable recency order without storing a timestamp per plan.
    delete positions[planId];
    positions[planId] = Math.round(top);
    const keys = Object.keys(positions);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_PLANS))) {
      delete positions[stale];
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
  } catch {
    // Persistence is a convenience. Losing it must never break the document.
  }
}

/**
 * Remember and restore the scroll position of a plan's document.
 *
 * Returns a callback ref for the scrolling element. `isReady` gates the
 * restore: scrolling before the document has content would land at the top of
 * an empty pane and then be overwritten by the real content arriving.
 */
export function usePlanReadingPosition(
  planId: string,
  isReady: boolean,
): (element: HTMLDivElement | null) => void {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef(0);
  const restoredForRef = useRef<string | null>(null);

  // A different plan is a different document, so the one-shot restore re-arms.
  if (restoredForRef.current !== null && restoredForRef.current !== planId) {
    restoredForRef.current = null;
  }

  const attach = useCallback((element: HTMLDivElement | null) => {
    if (elementRef.current && !element) window.clearTimeout(timerRef.current);
    elementRef.current = element;
  }, []);

  useEffect(() => {
    const element = elementRef.current;
    if (!element || !isReady || restoredForRef.current === planId) return;
    restoredForRef.current = planId;
    const top = read()[planId];
    if (!top || top < MIN_MEANINGFUL_SCROLL) return;
    // After paint, so the content the position refers to actually exists and
    // the element is tall enough to scroll.
    const frame = window.requestAnimationFrame(() => {
      if (elementRef.current) elementRef.current.scrollTop = top;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [planId, isReady]);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    const onScroll = (): void => {
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => write(planId, element.scrollTop), WRITE_DEBOUNCE_MS);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
      window.clearTimeout(timerRef.current);
      // Flush on unmount: the debounce would otherwise drop the last move,
      // which is the one that matters when someone navigates away.
      write(planId, element.scrollTop);
    };
  }, [planId, isReady]);

  return attach;
}
