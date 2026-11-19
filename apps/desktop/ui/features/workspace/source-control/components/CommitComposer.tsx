import { useState } from 'react';
import { CheckGlyph } from '../../../../components/icons/index.js';
import type { GitWorkspaceAction } from '../../../../platform/tauri/git/source-control-types.js';
import { fieldClass, Submit } from './SourceControlControls.js';

export function CommitComposer({
  stagedCount,
  hasConflicts,
  busy,
  run,
}: {
  stagedCount: number;
  hasConflicts: boolean;
  busy: boolean;
  run: (action: GitWorkspaceAction) => Promise<boolean>;
}): React.JSX.Element {
  const [message, setMessage] = useState('');
  const canCommit = !busy && Boolean(message.trim()) && stagedCount > 0 && !hasConflicts;

  const submitCommit = () => {
    if (!canCommit) return;
    void run({ kind: 'commit', message }).then((ok) => {
      if (ok) setMessage('');
    });
  };

  return (
    <form
      className="mb-2 flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submitCommit();
      }}
    >
      <textarea
        aria-label="Commit message"
        placeholder={
          hasConflicts
            ? 'Resolve conflicts before committing'
            : 'Message (⌘Enter to commit)'
        }
        rows={2}
        maxLength={10000}
        readOnly={busy}
        aria-busy={busy || undefined}
        value={message}
        onChange={(event) => setMessage(event.target.value.slice(0, 10000))}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canCommit) {
            event.preventDefault();
            submitCommit();
          }
        }}
        className={`${fieldClass} resize-none leading-snug ${busy ? 'opacity-60' : ''}`}
      />
      <Submit
        label="Commit"
        icon={CheckGlyph}
        disabled={!canCommit}
        fullWidth
      />
    </form>
  );
}
