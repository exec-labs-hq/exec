import { useEffect, useRef, type RefObject } from 'react';

import { TOP_LAYER_EXEMPT_ATTRIBUTE } from '../../../components/top-layer.js';

export { TOP_LAYER_EXEMPT_ATTRIBUTE };
const TOP_LAYER_EXEMPT = `[popover="manual"], [data-core-recovery-overlay="true"], [${TOP_LAYER_EXEMPT_ATTRIBUTE}="true"]`;

/**
 * Opens `<dialog>` over the Console while keeping `[popover="manual"]` toasts interactive:
 * `showModal()` marks manual popovers inert per HTML's modal blocking rule, so we set `open`
 * directly, mark ancestor siblings `inert`, and yield whenever `CoreRecoveryOverlay` mounts.
 */
export function useModalDialog(): RefObject<HTMLDialogElement | null> {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return undefined;
    const doc = dialog.ownerDocument;
    const ElementCtor = doc.defaultView?.HTMLElement ?? HTMLElement;
    const inerted = new Set<HTMLElement>();
    const releaseInert = (): void => {
      for (const sibling of inerted) sibling.inert = false;
      inerted.clear();
    };
    const applyInert = (): void => {
      const next = new Set<HTMLElement>();
      let node: HTMLElement | null = dialog;
      while (node && node !== doc.body) {
        const parent: HTMLElement | null = node.parentElement;
        if (parent) {
          for (const sibling of parent.children) {
            if (sibling !== node && sibling instanceof ElementCtor && !sibling.matches(TOP_LAYER_EXEMPT)) {
              next.add(sibling);
            }
          }
        }
        node = parent;
      }
      for (const sibling of inerted) {
        if (!next.has(sibling)) { sibling.inert = false; inerted.delete(sibling); }
      }
      for (const sibling of next) {
        if (!inerted.has(sibling) && !sibling.inert) { sibling.inert = true; inerted.add(sibling); }
      }
    };
    const closeDialog = (): void => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
      dialog.removeAttribute('open');
      releaseInert();
    };
    const sync = (): void => {
      if (doc.querySelector('[data-core-recovery-overlay="true"]') !== null) {
        closeDialog();
        return;
      }
      if (!dialog.hasAttribute('open')) dialog.setAttribute('open', '');
      applyInert();
    };
    sync();
    const Observer = doc.defaultView?.MutationObserver ?? MutationObserver;
    const observer = new Observer(sync);
    if (doc.body !== null) observer.observe(doc.body, { childList: true, subtree: true });
    const keepOpen = (event: Event): void => event.preventDefault();
    const holdEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') event.preventDefault();
    };
    dialog.addEventListener('cancel', keepOpen);
    dialog.addEventListener('keydown', holdEscape);
    return () => {
      observer.disconnect();
      dialog.removeEventListener('cancel', keepOpen);
      dialog.removeEventListener('keydown', holdEscape);
      closeDialog();
    };
  }, []);
  return ref;
}
