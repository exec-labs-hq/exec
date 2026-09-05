import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { Modal } from './modals/Modal.js';

export function WorkspaceEntryTrashDialog({
  entryName,
  dirtyCount,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  entryName: string | null;
  dirtyCount: number;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  return (
    <Modal
      open={entryName !== null}
      width={400}
      density="compact"
      title="Move to Trash?"
      busy={busy}
      onClose={onClose}
      onSubmit={onConfirm}
      footer={
        <HStack hAlign="end" gap={2}>
          <Button label="Cancel" variant="secondary" size="sm" onClick={onClose} isDisabled={busy} />
          <Button type="submit" label="Move to Trash" variant="destructive" size="sm" isLoading={busy} />
        </HStack>
      }
    >
      <VStack gap={3}>
        <Text type="supporting" color="secondary" display="block">
          {entryName} will be moved to Trash. You can restore it later from the Trash.
        </Text>
        {dirtyCount > 0 && (
          <p className="rounded-sm border border-destructive/30 px-3 py-2 text-[12px] text-foreground" role="alert">
            {dirtyCount === 1 ? 'One open editor has unsaved changes.' : `${dirtyCount} open editors have unsaved changes.`} Their changes will be discarded.
          </p>
        )}
        {error && <p className="rounded-sm border border-destructive/30 px-3 py-2 text-[12px] text-foreground" role="alert">{error}</p>}
      </VStack>
    </Modal>
  );
}
