import { useCallback, useEffect, useRef, useState } from 'react';

/** App UI that floats above page content and must be seen and clicked there. */
const OVERLAY_SELECTOR = [
  'dialog[open]',
  '[aria-modal="true"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-error-notice]',
  '[data-toast-id]',
  '[data-exec-standalone-toast]',
  '[role="alert"]',
].join(',');

/** True when an open overlay overlaps the page area, or any modal is open. */
export function isPageCovered(page: HTMLElement): boolean {
  const pageRect = page.getBoundingClientRect();
  for (const element of document.querySelectorAll(OVERLAY_SELECTOR)) {
    if (element.contains(page)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (element.matches('dialog[open], [aria-modal="true"]')) return true;
    const overlaps = rect.left < pageRect.right && rect.right > pageRect.left
      && rect.top < pageRect.bottom && rect.bottom > pageRect.top;
    if (overlaps) return true;
  }
  return false;
}

/** Whether an overlay currently covers the page, re-checked once per frame on DOM change. */
function usePageCovered(pageRef: React.RefObject<HTMLElement | null>): boolean {
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    let frame = 0;
    const check = (): void => {
      frame = 0;
      setCovered(pageRef.current ? isPageCovered(pageRef.current) : false);
    };
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'role', 'aria-modal', 'hidden', 'data-error-notice'],
    });
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    if (pageRef.current) resizeObserver?.observe(pageRef.current);
    // Popover-API menus open without a DOM mutation; `toggle` does not bubble.
    document.addEventListener('toggle', schedule, true);
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      resizeObserver?.disconnect();
      document.removeEventListener('toggle', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  }, [pageRef]);
  return covered;
}

/** The two native calls a freezable page needs. Both must be idempotent. */
export interface NativePageFreezeOps {
  /** A still image of the page as a data URL, or empty when it cannot be captured. */
  snapshot: (label: string) => Promise<string>;
  /** Hide (true) or restore (false) the native page. */
  setFrozen: (label: string, frozen: boolean) => Promise<unknown>;
}

export interface NativePageFreeze {
  /** Still image of the page to render in its place, or null while live. */
  snapshot: string | null;
  /** Call when the snapshot image has painted; the native page then steps aside. */
  onSnapshotShown: () => void;
}

/**
 * Swap the live native page for a still image while app UI covers it.
 *
 * The page is a native layer above all web content, so a web menu can neither
 * draw nor be clicked over it. While a menu or dialog overlaps the page, the
 * page area becomes a plain image of itself and the native view is hidden;
 * the menu is then ordinary web UI above an ordinary element.
 *
 * Invariant: the native page is hidden only while something covers it. Every
 * transition applies its target state outright (both native calls are
 * idempotent) rather than trusting a remembered flag, so a lost or reordered
 * call can never strand the page hidden. When the menu closes the native view
 * returns first and the image is removed after, so the page never flashes.
 */
export function useNativePageFreeze(
  label: string,
  pageRef: React.RefObject<HTMLElement | null>,
  opened: boolean,
  ops: NativePageFreezeOps,
): NativePageFreeze {
  const covered = usePageCovered(pageRef);
  const active = opened && covered;
  const [snapshot, setSnapshot] = useState<string | null>(null);
  // Bumped on every transition; async results from an older one are dropped.
  const generation = useRef(0);
  const coveredRef = useRef(active);
  coveredRef.current = active;

  const hidePage = useCallback((token: number): void => {
    if (token !== generation.current || !coveredRef.current) return;
    void ops.setFrozen(label, true).catch(() => {});
  }, [label, ops]);

  useEffect(() => {
    const token = ++generation.current;
    if (!active) {
      // The first run is the mount; the page's create call shows it.
      if (token === 1) return;
      void ops.setFrozen(label, false)
        .catch(() => {})
        .finally(() => {
          requestAnimationFrame(() => {
            if (token === generation.current) setSnapshot(null);
          });
        });
      return;
    }
    void ops.snapshot(label)
      .then((image) => {
        if (token !== generation.current) return;
        if (image) setSnapshot(image);
        else hidePage(token);
      })
      // Without an image the page area is briefly empty, but the menu above
      // it stays visible and usable, which is the part that must not fail.
      .catch(() => hidePage(token));
  }, [active, label, hidePage, ops]);

  const onSnapshotShown = useCallback((): void => {
    hidePage(generation.current);
  }, [hidePage]);

  return { snapshot, onSnapshotShown };
}
