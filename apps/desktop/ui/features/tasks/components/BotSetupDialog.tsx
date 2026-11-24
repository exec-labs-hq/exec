import type { ReactNode } from 'react';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';

/** Shared compact shell; form fields and persistence stay with the caller. */
export function BotSetupDialog({ mode, open, saving, canSubmit, error, onSubmit, onClose, children }: {
  mode: 'create' | 'edit';
  open: boolean;
  saving: boolean;
  canSubmit: boolean;
  error: string | null;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}): React.JSX.Element {
  const close = (): void => { if (!saving) onClose(); };
  return (
    <Modal
      open={open}
      title={mode === 'create' ? 'Create bot' : 'Edit bot'}
      subtitle={mode === 'create' ? 'Give your bot a name and a focus.' : 'Shape how your bot works with you.'}
      onClose={close}
      onSubmit={() => { if (canSubmit && !saving) onSubmit(); }}
      width={480}
      density="compact"
      purpose="form"
      busy={saving}
      footer={(
        <div className="flex w-full items-center justify-end gap-2">
          <button type="button" disabled={saving} onClick={close} className="h-8 rounded-sm px-3 type-button text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">Cancel</button>
          <button type="submit" disabled={!canSubmit || saving} className="h-8 rounded-sm bg-primary px-3 type-button font-medium text-primary-foreground outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground">{saving ? (mode === 'create' ? 'Creating...' : 'Saving...') : (mode === 'create' ? 'Create bot' : 'Save changes')}</button>
        </div>
      )}
    >
      {children}
      {error && <ErrorNotice title={error} />}
    </Modal>
  );
}
