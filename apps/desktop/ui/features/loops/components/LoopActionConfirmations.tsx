import { AlertDialog } from '@astryxdesign/core/AlertDialog';

import type { LoopView } from '../model/contracts.js';

/** Confirmation keeps schedule removal explicit without owning its request. */
export function LoopActionConfirmations({
  confirmDelete,
  onClearDelete,
  onDelete,
}: {
  confirmDelete: LoopView | null;
  onClearDelete: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  return (
    <>
      <AlertDialog
        isOpen={confirmDelete !== null}
        onOpenChange={(open) => {
          if (!open) onClearDelete();
        }}
        title="Delete this schedule?"
        description="Existing Goal execution records and reports will be kept."
        actionLabel="Delete schedule"
        cancelLabel="Keep"
        actionVariant="destructive"
        onAction={onDelete}
      />
    </>
  );
}
