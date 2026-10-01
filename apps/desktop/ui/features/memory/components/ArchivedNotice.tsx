import { SettingsButton } from '../../settings/public.js';

export interface ArchivedNoticeProps {
  isRestoring: boolean;
  onRestore: () => void;
}

export function ArchivedNotice({ isRestoring, onRestore }: ArchivedNoticeProps): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border bg-muted/40 px-3.5 py-3">
      <p className="type-caption text-muted-foreground">Agents cannot see or add this memory.</p>
      <SettingsButton
        label="Restore"
        variant="primary"
        onClick={onRestore}
        busy={isRestoring}
        busyLabel="Restoring"
      />
    </div>
  );
}
