import { useRef, useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Icon } from '@astryxdesign/core/Icon';
import { ArchiveGlyph } from '../../../components/icons/index.js';

export function SidebarTaskArchiveButton({
  id,
  title,
  onArchive,
  stopsWork,
  personal = false,
}: {
  id: string;
  title: string;
  personal?: boolean;
  onArchive: (id: string) => void | Promise<void>;
  /** Read only while the dialog is open, so rows never subscribe to live work. */
  stopsWork?: () => boolean;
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
  const stopping = confirming && (stopsWork?.() ?? false);
  return (
    <div className="mr-1 shrink-0">
      <button
        type="button"
        aria-label={`Archive ${title}`}
        disabled={busy}
        className="flex size-6 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        onClick={() => setConfirming(true)}
      >
        <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
      </button>
      <AlertDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={personal ? 'Archive bot?' : 'Archive task?'}
        description={stopping
          ? `This stops the work still running in this ${personal ? 'bot' : 'task'} and keeps its chat history in Settings > Archive.`
          : `Keep this ${personal ? 'bot' : 'task'} and its chat history in Settings > Archive.`}
        actionLabel={stopping ? 'Archive and stop' : personal ? 'Archive bot' : 'Archive task'}
        cancelLabel="Cancel"
        onAction={() => {
          void archive();
        }}
      />
    </div>
  );
}
