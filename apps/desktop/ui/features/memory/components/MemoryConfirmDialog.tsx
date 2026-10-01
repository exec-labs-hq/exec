import { Modal } from '../../../components/Modal.js';
import { SettingsButton, SettingsError } from '../../settings/public.js';

export interface MemoryConfirmDialogProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Required so every caller chooses destructive or positive styling on purpose. */
  isDanger: boolean;
  isBusy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export function MemoryConfirmDialog({
  isOpen,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  isDanger,
  isBusy = false,
  error,
  onConfirm,
  onCancel,
}: MemoryConfirmDialogProps): React.JSX.Element {
  return (
    <Modal
      open={isOpen}
      title={title}
      width={440}
      density="compact"
      purpose="form"
      busy={isBusy}
      onClose={() => { if (!isBusy) onCancel(); }}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <SettingsButton label={cancelLabel} variant="secondary" onClick={onCancel} disabled={isBusy} />
        <SettingsButton label={confirmLabel} variant={isDanger ? 'danger' : 'primary'} onClick={onConfirm} busy={isBusy} />
      </div>}
    >
      <p data-autofocus="true" tabIndex={-1} className="type-hint normal-case tracking-normal text-muted-foreground">{description}</p>
      {error && <div className="mt-3"><SettingsError message={error} /></div>}
    </Modal>
  );
}
