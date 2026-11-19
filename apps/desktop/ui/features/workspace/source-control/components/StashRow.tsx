import { ArchiveRestore, PackageOpen, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type {
  GitWorkspaceAction,
  GitWorkspaceSnapshot,
} from '../../../../platform/tauri/git/source-control-types.js';
import { ActionConfirmation } from './ConfirmAction.js';
import { CompactIconAction } from './SourceControlControls.js';

type StashEntry = GitWorkspaceSnapshot['stashes'][number];

/** The confirmation owns its own full-width line so a 220px rail never overflows. */
export function StashRow({
  stash,
  busy,
  run,
}: {
  stash: StashEntry;
  busy: boolean;
  run: (action: GitWorkspaceAction) => Promise<boolean>;
}): React.JSX.Element {
  const [pending, setPending] = useState<'pop' | 'drop' | null>(null);
  const confirm = async (kind: 'stashPop' | 'stashDrop'): Promise<boolean> => {
    const ok = await run({ kind, reference: stash.reference });
    if (ok) setPending(null);
    return ok;
  };
  return (
    <div className="rounded-compact-control px-1.5 py-1 interactive-surface">
      <div className="flex min-h-7 items-center justify-between gap-1.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs text-foreground" title={stash.subject}>
            {stash.subject}
          </p>
          <p className="font-mono type-micro text-muted-foreground">{stash.reference}</p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <CompactIconAction
            label={`Apply ${stash.reference}`}
            icon={ArchiveRestore}
            disabled={busy}
            onClick={() => void run({ kind: 'stashApply', reference: stash.reference })}
          />
          <CompactIconAction
            label={`Pop ${stash.reference}`}
            icon={PackageOpen}
            disabled={busy}
            onClick={() => setPending('pop')}
          />
          <CompactIconAction
            label={`Drop ${stash.reference}`}
            icon={Trash2}
            danger
            disabled={busy}
            onClick={() => setPending('drop')}
          />
        </div>
      </div>
      {pending === 'pop' && (
        <ActionConfirmation
          label="Pop"
          description={`Apply ${stash.reference}, then remove it if applying succeeds?`}
          disabled={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => confirm('stashPop')}
        />
      )}
      {pending === 'drop' && (
        <ActionConfirmation
          label="Drop"
          description={`Permanently remove ${stash.reference}? Its saved changes may not be recoverable.`}
          disabled={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => confirm('stashDrop')}
        />
      )}
    </div>
  );
}
