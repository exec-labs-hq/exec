import { Modal } from '../../../components/Modal.js';
import { SettingsButton } from '../../settings/public.js';
import { normalizeEpochMs } from '../model/time.js';

export interface RestoreTargetDialogProps {
  isOpen: boolean;
  targetTitle: string;
  targetArchivedAt?: number | null;
  busy?: boolean;
  onRestore: () => void;
  onKeepArchived: () => void;
  onDismiss: () => void;
}

export function RestoreTargetDialog({
  isOpen,
  targetTitle,
  targetArchivedAt,
  busy = false,
  onRestore,
  onKeepArchived,
  onDismiss,
}: RestoreTargetDialogProps): React.JSX.Element {
  const archivedAt = normalizeEpochMs(targetArchivedAt);
  const archivedDate = archivedAt
    ? new Date(archivedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : 'earlier';

  return (
    <Modal
      open={isOpen}
      title="You archived something similar"
      width={440}
      density="compact"
      purpose="form"
      busy={busy}
      onClose={() => { if (!busy) onDismiss(); }}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <SettingsButton label="Dismiss" variant="quiet" onClick={onDismiss} disabled={busy} />
        <SettingsButton label="Keep archived" variant="secondary" onClick={onKeepArchived} disabled={busy} />
        <SettingsButton label="Restore" variant="primary" onClick={onRestore} busy={busy} />
      </div>}
    >
      <p data-autofocus="true" tabIndex={-1} className="type-hint normal-case tracking-normal text-muted-foreground">
        “{targetTitle}” was archived on {archivedDate}.
      </p>
    </Modal>
  );
}
