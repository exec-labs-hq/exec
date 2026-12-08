import { guardToastExit } from './toast-exit-guard.js';

const TOP_LAYER_BLOCKER_SELECTOR = 'dialog[open], [data-core-recovery-overlay]';
const MANUAL_POPOVER_SELECTOR = '[popover="manual"]:not([data-core-recovery-overlay])';
const OBSERVED_ADDED_SELECTOR = 'dialog[open], [data-core-recovery-overlay], [data-toast-id]';

/** Re-promotes Astryx ToastViewport above any open `<dialog>` or recovery overlay in the CSS Top Layer. */
export function promoteToastViewports(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): void {
  if (!doc || !doc.querySelector(TOP_LAYER_BLOCKER_SELECTOR)) return;
  for (const vp of doc.querySelectorAll<HTMLElement>(MANUAL_POPOVER_SELECTOR)) {
    // Skip closed Astryx layer popovers (menus/selectors always carry an id; ToastViewport does not).
    if (vp.getAttribute('role') !== 'region' && vp.hasAttribute('id')) continue;
    if (typeof vp.hidePopover === 'function' && typeof vp.showPopover === 'function') {
      try { vp.hidePopover(); } catch { /* ignore */ }
      try { vp.showPopover(); } catch { /* ignore */ }
    }
  }
}

/** Promotes ToastViewport synchronously and again on the next microtask once new toast DOM settles. */
export function promoteToastViewportsAfterDispatch(doc?: Document): void {
  promoteToastViewports(doc);
  queueMicrotask(() => {
    promoteToastViewports(doc);
  });
}

/** Watches `doc.body` for modal `<dialog open>` additions/transitions and keeps ToastViewport on top. */
export function observeToastTopLayer(
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): () => void {
  if (!doc?.body || typeof MutationObserver === 'undefined') return () => undefined;
  promoteToastViewports(doc);
  const observer = new MutationObserver((records) => {
    const needsPromotion = records.some((record) => {
      if (record.type === 'attributes') {
        return record.target instanceof Element && record.target.matches('dialog[open]');
      }
      for (const node of record.addedNodes) {
        if (
          node instanceof Element
          && (node.matches(OBSERVED_ADDED_SELECTOR) || node.querySelector(OBSERVED_ADDED_SELECTOR) !== null)
        ) {
          return true;
        }
      }
      return false;
    });
    if (needsPromotion) promoteToastViewports(doc);
  });
  observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  const releaseExitGuard = guardToastExit(doc);
  return () => { observer.disconnect(); releaseExitGuard(); };
}
