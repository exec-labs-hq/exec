import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { KeyGlyph, XGlyph } from '../../../../components/icons/index.js';
import { Modal } from '../../../../components/Modal.js';
import { hostOf } from '../model/format.js';
import { useSavedPasswords } from '../useSavedPasswords.js';

interface SavedPasswordsDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Every password saved in the built-in browser, by site. Passwords themselves
 * stay in the Keychain and are never shown here; a row can only be removed.
 */
export function SavedPasswordsDialog({ open, onClose }: SavedPasswordsDialogProps): React.JSX.Element {
  const { logins, loading, error, remove } = useSavedPasswords(open);

  return (
    <Modal
      open={open}
      title="Saved passwords"
      subtitle="Kept in your macOS Keychain. The built-in browser offers to save a password when you sign in."
      onClose={onClose}
      width={520}
      purpose="info"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button label="Done" variant="secondary" size="sm" onClick={onClose} />
        </div>
      )}
    >
      {error && <ErrorNotice title={error} />}
      {loading && logins.length === 0 ? (
        <p className="px-1 py-4 type-caption text-muted-foreground">Loading saved passwords...</p>
      ) : logins.length === 0 ? (
        <p className="px-1 py-4 type-caption text-muted-foreground">No saved passwords yet.</p>
      ) : (
        <ul aria-label="Saved passwords" className="-mx-1 max-h-80 divide-y divide-border overflow-y-auto">
          {logins.map((login) => (
            <li key={login.id} className="flex items-center gap-3 px-1 py-2">
              <span className="shrink-0 text-icon-secondary">
                <Icon icon={KeyGlyph} size="xsm" color="inherit" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate type-caption font-medium text-foreground">{hostOf(login.origin)}</span>
                <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">
                  {login.username || 'No username'}
                </span>
              </span>
              <button
                type="button"
                onClick={() => remove(login)}
                aria-label={`Delete password for ${login.username || hostOf(login.origin)}`}
                className="flex size-6 shrink-0 items-center justify-center rounded-sm text-icon-secondary transition-colors interactive-surface hover:text-danger"
              >
                <Icon icon={XGlyph} size="xsm" color="inherit" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
