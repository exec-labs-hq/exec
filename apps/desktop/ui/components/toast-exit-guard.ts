const COLLAPSE_PROPERTY = 'grid-template-rows';
/** A row opens in about 125 ms, so a row still collapsed and idle after this long is not going to open. */
const SETTLE_MS = 500;
const ROW_SELECTOR = '[data-toast-id]';

function isStranded(row: HTMLElement): boolean {
  const animations = typeof row.getAnimations === 'function' ? row.getAnimations().length : 0;
  return animations === 0 && row.isConnected && row.ownerDocument.defaultView?.getComputedStyle(row).gridTemplateRows === '0px';
}

/**
 * Astryx removes a dismissed toast only when its row reports `transitionend` for `grid-template-rows`.
 * A row is mounted collapsed, so a toast dismissed before its opening transition starts never changes
 * `grid-template-rows`: no transition runs, no event fires, and the invisible toast stays in the DOM.
 * If a toast row is still collapsed with nothing animating shortly after it was added, report the end of
 * its collapse ourselves so Astryx can finish the exit.
 */
export function guardToastExit(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): () => void {
  if (!doc?.body || typeof MutationObserver === 'undefined') return () => undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const watch = (row: HTMLElement): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!isStranded(row)) return;
      const ended = new Event('transitionend', { bubbles: true });
      Object.defineProperty(ended, 'propertyName', { value: COLLAPSE_PROPERTY });
      row.dispatchEvent(ended);
    }, SETTLE_MS);
    timers.add(timer);
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(ROW_SELECTOR)) watch(node);
        for (const row of node.querySelectorAll<HTMLElement>(ROW_SELECTOR)) watch(row);
      }
    }
  });
  observer.observe(doc.body, { subtree: true, childList: true });
  return () => {
    observer.disconnect();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
}
