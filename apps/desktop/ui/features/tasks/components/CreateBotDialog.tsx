import { descriptionProblem, titleProblem, type IdentityDraft } from '../model/identity-editor.js';
import { BotSetupDialog } from './BotSetupDialog.js';
import { BotSetupForm } from './BotSetupForm.js';
import type { ReactNode } from 'react';

export interface CreateBotDialogProps {
  open: boolean;
  draft: IdentityDraft;
  saving: boolean;
  error: string | null;
  onChange: (draft: IdentityDraft) => void;
  onCreate: () => void;
  onClose: () => void;
  engineField?: ReactNode;
  canCreate?: boolean;
}

/** Controlled setup presentation; the host owns idempotent creation and account lifetime. */
export function CreateBotDialog({ open, draft, saving, error, onChange, onCreate, onClose, engineField, canCreate = true }: CreateBotDialogProps): React.JSX.Element {
  const titleError = titleProblem(draft.title);
  const descriptionError = descriptionProblem(draft.description);
  return (
    <BotSetupDialog mode="create" open={open} saving={saving} canSubmit={canCreate && !titleError && !descriptionError} error={error} onSubmit={onCreate} onClose={onClose}>
      <BotSetupForm
        draft={draft}
        previewPreset={draft.appearance === 'default' ? 'teal' : draft.appearance}
        disabled={saving}
        titleError={draft.title.length > 0 ? titleError : null}
        descriptionError={descriptionError}
        engineField={engineField}
        onChange={onChange}
      />
    </BotSetupDialog>
  );
}
