import { useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Icon } from '@astryxdesign/core/Icon';
import { ArchiveGlyph } from '../../../components/icons/index.js';

export function SidebarTaskArchiveButton({
  id,
  title,
  onArchive,
}: {
  id: string;
  title: string;
  onArchive: (id: string) => void | Promise<void>;
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const archive = async () => {
    if (pending.current) return;
    pending.current = true;
    setConfirming(false);
    setBusy(true);
    try {
      await onArchive(id);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="mr-1 shrink-0">
      <button
        type="button"
        aria-label={`Archive ${title}`}
        disabled={busy}
        className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        onClick={() => setConfirming(true)}
      >
        <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
      </button>
      <AlertDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title="Archive task?"
        description="Keep this task and its chat history in Settings > Archive."
        actionLabel="Archive task"
        cancelLabel="Cancel"
        onAction={() => {
          void archive();
        }}
      />
    </div>
  );
}
