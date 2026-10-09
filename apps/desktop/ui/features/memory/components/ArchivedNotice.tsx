import { SettingsButton } from '../../settings/public.js';

export interface ArchivedNoticeProps {
  isRestoring: boolean;
  disabled?: boolean;
  onRestore: () => void;
}

export function ArchivedNotice({ isRestoring, onRestore, disabled }: ArchivedNoticeProps): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-3 rounded-sm border border-border bg-muted/40 px-3.5 py-3">
      <p className="type-caption text-muted-foreground">Agents cannot see or add this memory.</p>
      <SettingsButton
        label="Restore"
        variant="primary"
        onClick={onRestore}
        busy={isRestoring}
        disabled={disabled}
        busyLabel="Restoring"
      />
    </div>
  );
}
