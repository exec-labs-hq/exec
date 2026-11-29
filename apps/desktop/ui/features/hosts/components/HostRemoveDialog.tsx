import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { useState } from 'react';
import { showErrorToast } from '../../../components/toast.js';
import type { SshHostSummary } from '../../../entities/ssh-host/public.js';
import { removeSshHost } from '../../../platform/tauri/hosts.js';
import { hostActionErrorMessage } from '../model/validation.js';

export interface HostRemoveDialogProps {
  host: SshHostSummary | null;
  onClose: () => void;
  onComplete: () => void;
  forgetLocally?: boolean;
}

export function HostRemoveDialog({
  host,
  onClose,
  onComplete,
  forgetLocally = false,
}: HostRemoveDialogProps): React.JSX.Element {
  const [busy, setBusy] = useState(false);

  const handleRemove = async (): Promise<void> => {
    if (!host || busy) return;
    setBusy(true);
    try {
      await removeSshHost(host.id, forgetLocally);
      onComplete();
    } catch (failure) {
      showErrorToast(
        hostActionErrorMessage(failure, `Could not remove ${host.label}. Try again.`),
        `ssh-host-remove-${host.id}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const hostName = host?.label || host?.hostname || 'this SSH host';
  const title = forgetLocally ? `Forget ${hostName} locally?` : `Remove ${hostName}?`;
  const description = forgetLocally
    ? 'This removes the saved host from this Mac. The runner keeps its current access, and scheduled Loops or active runs may continue.'
    : 'Exec removes the saved host after revoking its runner access. If revocation is pending, Exec retries when it can reach the cloud. Remote checkouts, memory, and run history are kept.';

  return (
    <AlertDialog
      isOpen={host !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={title}
      description={description}
      actionLabel={forgetLocally ? 'Forget locally anyway' : 'Remove host'}
      cancelLabel="Keep host"
      actionVariant="destructive"
      onAction={() => void handleRemove()}
    />
  );
}
