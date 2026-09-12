import { useEffect, useRef, type ReactNode } from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';

export interface ModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  onSubmit?: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number;
  busy?: boolean;
  density?: 'default' | 'compact';
  purpose?: 'info' | 'form' | 'required';
}

/** Shared form-dialog shell. Astryx owns focus trapping, Escape, backdrop,
 * scroll locking, and reduced-motion behavior; this wrapper adds the app-wide
 * Command+Enter submit convention and reliable backdrop/outside-click dismissal. */
export function Modal({
  open,
  title,
  subtitle,
  onClose,
  onSubmit,
  children,
  footer,
  width = 640,
  busy = false,
  density = 'default',
  purpose = 'info',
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

    const getDialog = (): HTMLDialogElement | null =>
      dialogRef.current ?? document.querySelector<HTMLDialogElement>('dialog[open]');

    const onPointerDown = (event: PointerEvent) => {
      const dialog = getDialog();
      if (!dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isInside =
        rect.top <= event.clientY &&
        event.clientY <= rect.bottom &&
        rect.left <= event.clientX &&
        event.clientX <= rect.right;
      pointerDownOutside.current = !isInside;
    };

    const onPointerUp = (event: PointerEvent) => {
      if (!pointerDownOutside.current || busy) {
        pointerDownOutside.current = false;
        return;
      }
      const dialog = getDialog();
      if (!dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isInside =
        rect.top <= event.clientY &&
        event.clientY <= rect.bottom &&
        rect.left <= event.clientX &&
        event.clientX <= rect.right;
      if (!isInside) {
        onClose();
      }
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
      className={`exec-modal${density === 'compact' ? ' exec-modal--compact' : ''}`}
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      purpose={purpose}
      width={width}
      maxHeight="min(760px, calc(100vh - 48px))"
    >
      <form
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onSubmit?.();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.metaKey && !busy) {
            event.preventDefault();
            onSubmit?.();
          }
        }}
      >
        <Layout
          height="auto"
          header={<DialogHeader title={title} subtitle={subtitle} onOpenChange={() => onClose()} />}
          content={children != null ? <LayoutContent>{children}</LayoutContent> : undefined}
          footer={footer ? <LayoutFooter>{footer}</LayoutFooter> : undefined}
        />
      </form>
    </Dialog>
  );
}
