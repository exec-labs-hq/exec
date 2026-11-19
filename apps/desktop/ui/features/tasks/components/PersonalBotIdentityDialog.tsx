import type { PersonalIdentity } from '../../../entities/harness/model/personal-appearance.js';
import { Modal } from '../../../components/Modal.js';
import { usePersonalBotIdentity } from '../runtime/usePersonalBotIdentity.js';
import { usePersonalIdentityEditor } from '../runtime/usePersonalIdentityEditor.js';
import { PersonalIdentityEditor } from './PersonalIdentityEditor.js';
import type { PersonalBotBinding } from './PersonalBotHeader.js';

/** The keyed host gives sidebar edits their own finite lifetime, independent of the browsed chat. */
export function PersonalBotIdentityDialog({ accountId, conversationId, onSaved, onClose }: {
  accountId: string;
  conversationId: string;
  onSaved: (identity: PersonalIdentity) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { binding, failed } = usePersonalBotIdentity(accountId, conversationId, undefined, onSaved);
  if (binding && !binding.readOnly) return <ResolvedIdentityDialog binding={binding} onClose={onClose} />;
  return <Modal open title="Edit bot" onClose={onClose} width={480} density="compact">
    <p role={failed ? 'alert' : 'status'} className="type-caption text-muted-foreground">
      {failed ? "This bot cannot be edited right now. Close this window and try again." : 'Loading bot...'}
    </p>
  </Modal>;
}

function ResolvedIdentityDialog({ binding, onClose }: { binding: PersonalBotBinding; onClose: () => void }): React.JSX.Element {
  const editor = usePersonalIdentityEditor({ ...binding, onSaved: identity => { binding.onSaved(identity); onClose(); } });
  return <PersonalIdentityEditor open accountId={binding.accountId} engine={binding.engine} identity={binding.identity} editor={editor} onClose={onClose} />;
}
