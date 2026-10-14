import { useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Icon } from '@astryxdesign/core/Icon';
import { ArchiveGlyph } from '../../../components/icons/index.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { worktreeDisplayName } from '../../../entities/workspace/model/worktree-name.js';

/** Confirms archiving before handing the worktree to the existing lifecycle. */
export function SidebarArchiveButton({
  thread,
  onArchive,
}: {
  thread: Thread;
  onArchive: (threadId: string) => void;
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const name = worktreeDisplayName(thread);
  return (
    <div className="shrink-0" onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        aria-label={`Archive ${name}`}
        title="Archive work tree"
        className="flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setConfirming(true)}
      >
        <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
      </button>
      <AlertDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title="Archive work tree?"
        description="Keep available changes and chat history in Settings > Archive. Remove the active folder."
        actionLabel="Archive work tree"
        cancelLabel="Cancel"
        onAction={() => {
          setConfirming(false);
          onArchive(thread.id);
        }}
      />
    </div>
  );
}
