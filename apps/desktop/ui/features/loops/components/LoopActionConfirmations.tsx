import { AlertDialog } from '@astryxdesign/core/AlertDialog';

import type { LoopRun, LoopView } from '../model/contracts.js';

/** Confirmation dialogs keep destructive actions explicit without owning their requests. */
export function LoopActionConfirmations({
  confirmDelete,
  confirmCancel,
  onClearDelete,
  onClearCancel,
  onDelete,
  onCancel,
}: {
  confirmDelete: LoopView | null;
  confirmCancel: LoopRun | null;
  onClearDelete: () => void;
  onClearCancel: () => void;
  onDelete: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  return (
    <>
      <AlertDialog
        isOpen={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open) onClearDelete();
        }}
        title="Delete this Loop?"
        description="Existing Runs and local reports will be kept."
        actionLabel="Delete Loop"
        cancelLabel="Keep"
        actionVariant="destructive"
        onAction={onDelete}
      />

      <AlertDialog
        isOpen={confirmCancel !== null}
        onOpenChange={(open) => {
          if (!open) onClearCancel();
        }}
        title="Cancel this Run?"
        description="Its workspace and report will be kept."
        actionLabel="Cancel run"
        cancelLabel="Keep"
        actionVariant="destructive"
        onAction={onCancel}
      />
    </>
  );
}
