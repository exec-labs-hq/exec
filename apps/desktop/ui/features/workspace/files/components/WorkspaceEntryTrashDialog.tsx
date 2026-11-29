import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { Modal } from '../../../../components/Modal.js';
import { formatHostDisplayPath, isRemoteQualifiedPath } from '../../../../entities/ssh-host/public.js';

export function WorkspaceEntryTrashDialog({
  entryName,
  entryPath = null,
  isRemote,
  dirtyCount,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  entryName: string | null;
  entryPath?: string | null;
  isRemote?: boolean;
  dirtyCount: number;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  const remote = isRemote ?? isRemoteQualifiedPath(entryPath ?? entryName);
  const displayName = entryName ? formatHostDisplayPath(entryName) : null;
  return (
    <Modal
      open={entryName !== null}
      width={400}
      density="compact"
      title={remote ? 'Delete permanently?' : 'Move to Trash?'}
      busy={busy}
      onClose={onClose}
      onSubmit={onConfirm}
      footer={
        <HStack hAlign="end" gap={2}>
          <Button label="Cancel" variant="secondary" size="sm" onClick={onClose} isDisabled={busy} />
          <Button
            type="submit"
            label={remote ? 'Delete permanently' : 'Move to Trash'}
            variant="destructive"
            size="sm"
            isLoading={busy}
          />
        </HStack>
      }
    >
      <VStack gap={3}>
        <p className="type-caption text-muted-foreground">
          {remote
            ? `${displayName} will be permanently deleted from the remote host. This action cannot be undone.`
            : `${displayName} will be moved to Trash. You can restore it later from the Trash.`}
        </p>
        {dirtyCount > 0 && (
          <p className="rounded-sm border border-border bg-muted/40 px-3 py-2 type-caption text-muted-foreground">
            {dirtyCount === 1
              ? 'One open editor has unsaved changes.'
              : `${dirtyCount} open editors have unsaved changes.`}{' '}
            Their changes will be discarded.
          </p>
        )}
        {error && <ErrorNotice title={error} />}
      </VStack>
    </Modal>
  );
}
