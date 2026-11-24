import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

export function AnchoredPopover({
  open,
  anchor,
  label,
  width,
  onClose,
  children,
}: {
  open: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  width: number;
  onClose: () => void;
  children: React.ReactNode;
}): React.JSX.Element | null {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [anchor, onClose, open]);

  if (!open) return null;
  const box = anchor.current?.getBoundingClientRect();
  const top = (box?.bottom ?? 0) + 6;
  const left = Math.min(
    Math.max(8, box?.left ?? 8),
    Math.max(8, window.innerWidth - width - 8),
  );
  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      className="fixed z-[80] rounded-card border border-border bg-card shadow-floating"
      style={{ width, top, left }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
        anchor.current?.focus();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
