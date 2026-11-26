import { GitBranch, Pencil } from 'lucide-react';
import { useId, useState } from 'react';
import type {
  GitWorkspaceAction,
  GitWorkspaceSnapshot,
} from '../../../../platform/tauri/git/source-control-types.js';
import { ConfirmAction } from './ConfirmAction.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import { CompactIconAction, compactInputClass } from './SourceControlControls.js';

export function BranchTools({
  snapshot,
  busy,
  run,
  open,
  onToggle,
}: {
  snapshot: GitWorkspaceSnapshot;
  busy: boolean;
  run: (action: GitWorkspaceAction) => Promise<boolean>;
  open?: boolean;
  onToggle?: () => void;
}): React.JSX.Element {
  const [name, setName] = useState('');
  const [base, setBase] = useState('');
  const id = useId();
  const renameId = `${id}-rename`;
  const rebaseId = `${id}-rebase`;
  return (
    <PanelDisclosure title="Manage current branch" open={open} onToggle={onToggle}>
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          void run({ kind: 'renameBranch', branch: name.trim() }).then((ok) => {
            if (ok) setName('');
          });
        }}
      >
        <label htmlFor={renameId} className="type-micro text-muted-foreground">
          Rename branch
        </label>
        <div className="flex items-center gap-1">
          <input
            id={renameId}
            placeholder={snapshot.branch ? `Rename ${snapshot.branch}...` : 'New branch name...'}
            value={name}
            onChange={(event) => setName(event.target.value.slice(0, 240))}
            disabled={busy}
            className={compactInputClass}
          />
          <CompactIconAction
            type="submit"
            label="Rename branch"
            icon={Pencil}
            bordered
            disabled={busy || !snapshot.branch || !name.trim() || name.trim() === snapshot.branch}
          />
        </div>
      </form>
      <div className="-mx-2.5 mt-2.5 flex flex-col gap-1.5 border-t border-border px-2.5 pt-2.5">
        <label htmlFor={rebaseId} className="type-micro text-muted-foreground">
          Rebase onto
        </label>
        <input
          id={rebaseId}
          placeholder="Base branch..."
          value={base}
          onChange={(event) => setBase(event.target.value.slice(0, 240))}
          disabled={busy}
          className={compactInputClass}
        />
        <ConfirmAction
          key={`${snapshot.revision}:${base}`}
          label="Rebase branch"
          icon={GitBranch}
          fullWidth
          description={`Replay ${snapshot.branch ?? 'this branch'} at ${snapshot.head?.slice(0, 8) ?? 'its current commit'} onto ${base.trim()}? Commit identities may change.`}
          disabled={busy || !snapshot.branch || !base.trim() || !!snapshot.operation || snapshot.files.length > 0}
          onConfirm={() => run({ kind: 'rebase', base: base.trim() })}
        />
      </div>
    </PanelDisclosure>
  );
}
