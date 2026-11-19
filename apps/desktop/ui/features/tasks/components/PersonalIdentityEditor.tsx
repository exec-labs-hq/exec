import type { PersonalIdentity } from '../../../entities/harness/model/personal-appearance.js';
import { previewPreset } from '../model/identity-editor.js';
import type { PersonalIdentityEditor as Editor } from '../runtime/usePersonalIdentityEditor.js';
import type { PersonalBotEngine } from '../model/personal-bot-engine.js';
import { useBotEffortDraft } from '../runtime/useBotEffortDraft.js';
import { BotEffortSettings } from './BotEffortSettings.js';
import { BotSetupDialog } from './BotSetupDialog.js';
import { BotSetupForm } from './BotSetupForm.js';

/** One explicit save applies the bot's name, instructions and icon atomically. */
export function PersonalIdentityEditor({ open, identity, editor, onClose, accountId = null, engine }: {
  open: boolean;
  identity: PersonalIdentity;
  editor: Editor;
  onClose: () => void;
  accountId?: string | null;
  engine?: PersonalBotEngine;
}): React.JSX.Element {
  const { draft, setDraft, saving, error, titleError, descriptionError, dirty, conflicted } = editor;
  const effort = useBotEffortDraft(accountId, identity.conversationId, engine);
  return (
    <BotSetupDialog
      mode="edit"
      open={open}
      saving={saving}
      canSubmit={(dirty || effort.dirty) && !titleError && !descriptionError && !conflicted}
      error={error}
      onSubmit={() => void editor.save(effort.dirty ? effort.commit : undefined)}
      onClose={onClose}
    >
      <BotSetupForm draft={draft} previewPreset={previewPreset(identity, draft)} disabled={saving}
        titleError={titleError} descriptionError={descriptionError} onChange={setDraft}
        engineField={engine && <BotEffortSettings value={effort} disabled={saving} />} />
    </BotSetupDialog>
  );
}
