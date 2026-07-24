import { useEffect, type ReactNode } from 'react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';

export interface ModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  onSubmit?: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  busy?: boolean;
}

/** Shared form-dialog shell. Astryx owns focus trapping, Escape, backdrop,
 * scroll locking, and reduced-motion behavior; this wrapper adds the app-wide
 * Command+Enter submit convention. */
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
}: ModalProps): React.JSX.Element {
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('dialog [data-autofocus="true"]')?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  return (
    <Dialog
      className="vox-modal"
      isOpen={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      purpose="form"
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
          content={<LayoutContent>{children}</LayoutContent>}
          footer={footer ? <LayoutFooter>{footer}</LayoutFooter> : undefined}
        />
      </form>
    </Dialog>
  );
}
