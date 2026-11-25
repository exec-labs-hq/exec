import { useEffect, useRef, type ReactNode } from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { isToastInteraction } from './toast.js';

export interface ModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  onSubmit?: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number | string;
  /** Overrides the default cap, for a large two-pane surface. */
  maxHeight?: string;
  busy?: boolean;
  density?: 'default' | 'compact';
  purpose?: 'info' | 'form' | 'required';
  /**
   * Render `children` edge to edge with no header, padding, form, or footer,
   * for a surface that draws its own frame (a rail and pane split, say).
   * `title` still names the dialog for assistive technology.
   */
  bare?: boolean;
}

function isInsideDialog(dialog: HTMLDialogElement, event: PointerEvent): boolean {
  // An anchored popover can paint outside the dialog while remaining a DOM descendant.
  // Native backdrop clicks target the dialog itself, so those still need the bounds check.
  if (isToastInteraction(event)) return true;
  if (event.target !== dialog && event.composedPath().includes(dialog)) return true;
  const { top, right, bottom, left } = dialog.getBoundingClientRect();
  return top <= event.clientY && event.clientY <= bottom && left <= event.clientX && event.clientX <= right;
}

/** Shared form-dialog shell with the existing Command+Enter convention. */
export function Modal({
  open,
  title,
  subtitle,
  onClose,
  onSubmit,
  children,
  footer,
  width = 640,
  maxHeight = 'min(760px, calc(100vh - 48px))',
  busy = false,
  density = 'default',
  purpose = 'info',
  bare = false,
}: ModalProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutside = useRef(false);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('dialog [data-autofocus="true"]')?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const getDialog = (): HTMLDialogElement | null => dialogRef.current ?? document.querySelector<HTMLDialogElement>('dialog[open]');

    const onPointerDown = (event: PointerEvent): void => {
      const dialog = getDialog();
      if (!dialog) return;
      pointerDownOutside.current = !isInsideDialog(dialog, event);
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (!pointerDownOutside.current || busy) {
        pointerDownOutside.current = false;
        return;
      }
      const dialog = getDialog();
      if (!dialog) return;
      if (!isInsideDialog(dialog, event)) onClose();
      pointerDownOutside.current = false;
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
    };
  }, [open, busy, onClose]);

  return (
    <Dialog
      ref={dialogRef}
      className={bare ? undefined : `exec-modal${density === 'compact' ? ' exec-modal--compact' : ''}`}
      aria-label={bare ? title : undefined}
      padding={bare ? 0 : undefined}
      isOpen={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      purpose={purpose}
      width={width}
      maxHeight={maxHeight}
    >
      {bare ? children : (
        <form
          aria-busy={busy}
          onSubmit={(event) => { event.preventDefault(); if (!busy) onSubmit?.(); }}
          onKeyDown={(event) => { if (event.key === 'Enter' && event.metaKey && !busy) { event.preventDefault(); onSubmit?.(); } }}
        >
          <Layout
            height="auto"
            header={<DialogHeader title={title} subtitle={subtitle} onOpenChange={() => onClose()} />}
            content={children != null ? <LayoutContent>{children}</LayoutContent> : undefined}
            footer={footer ? <LayoutFooter>{footer}</LayoutFooter> : undefined}
          />
        </form>
      )}
    </Dialog>
  );
}
