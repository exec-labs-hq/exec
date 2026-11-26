import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isToastInteraction } from './toast.js';

const VIEWPORT_MARGIN = 8;
const OFFSET_PX = 6;

export interface AnchoredPopoverProps {
  open: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  width: number;
  onClose: () => void;
  placement?: 'below' | 'above';
  align?: 'start' | 'end';
  className?: string;
  children: React.ReactNode;
}

export function AnchoredPopover({
  open,
  anchor,
  label,
  width,
  onClose,
  placement = 'below',
  align = 'start',
  className = '',
  children,
}: AnchoredPopoverProps): React.JSX.Element | null {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const doc = anchor.current?.ownerDocument ?? document;
  const win = doc.defaultView ?? window;

  useLayoutEffect(() => {
    if (!open || !panel.current) {
      setCoords(null);
      return;
    }
    const box = anchor.current?.getBoundingClientRect();
    const height = panel.current.getBoundingClientRect().height;
    const rawLeft = align === 'end' ? (box?.right ?? width) - width : (box?.left ?? VIEWPORT_MARGIN);
    const rawTop = placement === 'above'
      ? (box?.top ?? 0) - height - OFFSET_PX
      : (box?.bottom ?? 0) + OFFSET_PX;
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, rawLeft),
      Math.max(VIEWPORT_MARGIN, win.innerWidth - width - VIEWPORT_MARGIN),
    );
    const top = Math.min(
      Math.max(VIEWPORT_MARGIN, rawTop),
      Math.max(VIEWPORT_MARGIN, win.innerHeight - height - VIEWPORT_MARGIN),
    );
    setCoords((prev) => (prev?.top === top && prev?.left === left ? prev : { top, left }));
  }, [align, anchor, open, placement, width, win]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent): void => {
      if (isToastInteraction(event)) return;
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.current?.contains(target)) {
        closeRef.current();
      }
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeRef.current();
      anchor.current?.focus();
    };
    const closeOnResize = (): void => closeRef.current();
    win.addEventListener('pointerdown', closeOutside);
    win.addEventListener('keydown', closeOnEscape);
    win.addEventListener('resize', closeOnResize);
    return () => {
      win.removeEventListener('pointerdown', closeOutside);
      win.removeEventListener('keydown', closeOnEscape);
      win.removeEventListener('resize', closeOnResize);
    };
  }, [anchor, open, win]);
  if (!open) return null;
  const box = anchor.current?.getBoundingClientRect();
  const fallbackLeft = Math.min(
    Math.max(VIEWPORT_MARGIN, align === 'end' ? (box?.right ?? width) - width : (box?.left ?? VIEWPORT_MARGIN)),
    Math.max(VIEWPORT_MARGIN, win.innerWidth - width - VIEWPORT_MARGIN),
  );
  const fallbackTop = Math.max(
    VIEWPORT_MARGIN,
    placement === 'above' ? (box?.top ?? 0) - OFFSET_PX : (box?.bottom ?? 0) + OFFSET_PX,
  );
  const resolved = coords ?? { top: fallbackTop, left: fallbackLeft };

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-placement={placement}
      className={`fixed z-[80] rounded-card border border-border bg-card shadow-floating outline-none ${className}`.trim()}
      style={{ width, top: resolved.top, left: resolved.left }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
        anchor.current?.focus();
      }}
    >
      {children}
    </div>,
    doc.body,
  );
}
