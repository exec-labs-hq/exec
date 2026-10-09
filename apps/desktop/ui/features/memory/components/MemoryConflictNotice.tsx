import { SettingsButton } from '../../settings/public.js';

const DEFAULT_MESSAGE = 'This memory changed. Your draft is kept. Read it again before saving.';

export interface MemoryConflictNoticeProps {
  message: string | null;
  reading: boolean;
  onRead: () => void;
}

/** A recoverable save conflict: the message and the one action that resolves it stay together. */
export function MemoryConflictNotice({ message, reading, onRead }: MemoryConflictNoticeProps): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-sm border border-act/20 bg-act/12 px-3.5 py-3 dark:border-act/30 dark:bg-act/20"
    >
      <p className="type-caption text-foreground">{message ?? DEFAULT_MESSAGE}</p>
      <SettingsButton label="Read latest memory" variant="secondary" busy={reading} onClick={onRead} />
    </div>
  );
}
