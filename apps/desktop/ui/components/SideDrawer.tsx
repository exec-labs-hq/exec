import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

const FOCUSABLE = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([disabled]):not([tabindex="-1"])',
].join(', ');

/** Matches the exit animation in `index.css` (`side-drawer-out`), plus a frame of slack. */
const EXIT_MS = 260;

/**
 * A right-hand drawer, attached to the right, top and bottom edges of its nearest positioned ancestor,
 * that slides over it and leaves the page beneath it visible. It owns the shared behavior: the scrim, enter and exit motion, Escape and scrim dismissal,
 * a Tab loop, initial focus, and (optionally) focus return. Content and its own close button come from
 * `children`, which receives the animated `close`.
 */
export function SideDrawer({
  label,
  maxWidth,
  initialFocus = '[data-autofocus="true"]',
  restoreFocus = true,
  onClose,
  children,
}: {
  /** Names the dialog for assistive technology. */
  label: string;
  /** Panel width cap in px; the panel is full width in a narrower container. */
  maxWidth: number;
  /** Selector of the element to focus once open. */
  initialFocus?: string;
  /** Whether closing returns focus to what had it on open. Pass false when the caller places focus itself. */
  restoreFocus?: boolean;
  /** Called after the exit motion; unmounting the drawer directly skips the motion. */
  onClose: () => void;
  children: ReactNode | ((close: () => void) => ReactNode);
}): React.JSX.Element {
  const panel = useRef<HTMLElement>(null);
  const closeTimer = useRef<number | null>(null);
  const closing = useRef(false);
  const onCloseRef = useRef(onClose);
  const initialFocusRef = useRef(initialFocus);
  const restoreFocusRef = useRef(restoreFocus);
  onCloseRef.current = onClose;
  initialFocusRef.current = initialFocus;
  restoreFocusRef.current = restoreFocus;
  const [closingState, setClosingState] = useState(false);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    setClosingState(true);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    closeTimer.current = window.setTimeout(() => onCloseRef.current(), reduced ? 0 : EXIT_MS);
  }, []);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // Focus once the first frame is out, without scrolling: a scroll here would jolt the slide.
    const frame = window.requestAnimationFrame(() => {
      (panel.current?.querySelector<HTMLElement>(initialFocusRef.current) ?? panel.current)?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      if (restoreFocusRef.current) previous?.focus();
    };
  }, []);

  const state = closingState ? 'closing' : 'open';
  return (
    <div className="absolute inset-0 z-20 flex justify-end overflow-hidden">
      <div aria-hidden="true" data-state={state} className="side-drawer-scrim absolute inset-0 bg-background/60" onClick={close} />
      <aside
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        style={{ maxWidth }}
        data-state={state}
        className="side-drawer-panel relative h-full w-full overflow-auto border-l border-border bg-background shadow-floating outline-none"
        onKeyDown={(event) => {
          if (event.defaultPrevented) return;
          if (event.key === 'Escape') { event.preventDefault(); close(); return; }
          if (event.key !== 'Tab' || !event.currentTarget.contains(event.target as Node)) return;
          const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
          if (focusable.length === 0) { event.preventDefault(); event.currentTarget.focus(); return; }
          const first = focusable[0]!;
          const last = focusable[focusable.length - 1]!;
          const active = document.activeElement as HTMLElement | null;
          const outside = !active || active === event.currentTarget || !event.currentTarget.contains(active);
          const beforeFirst = outside || Boolean(first.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_PRECEDING);
          const afterLast = outside || Boolean(last.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING);
          if (!event.shiftKey) {
            if (active === last || afterLast) { event.preventDefault(); first.focus(); }
            else if (beforeFirst) { event.preventDefault(); first.focus(); }
          } else if (active === first || beforeFirst) {
            event.preventDefault();
            last.focus();
          } else if (afterLast) {
            event.preventDefault();
            last.focus();
          }
        }}
      >
        {typeof children === 'function' ? children(close) : children}
      </aside>
    </div>
  );
}
