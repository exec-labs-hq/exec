import { ErrorNotice } from '../../../components/ErrorNotice.js';

const DEFAULT_MESSAGE = 'This memory changed. Your draft is kept. Read it again before saving.';

export interface MemoryConflictNoticeProps {
  message: string | null;
  reading?: boolean;
  onRead: () => void;
}

/** A recoverable save conflict: the message and the one action that resolves it stay together. */
export function MemoryConflictNotice({ message, onRead }: MemoryConflictNoticeProps): React.JSX.Element | null {
  return (
    <ErrorNotice
      persistent
      title={message ?? DEFAULT_MESSAGE}
      action={{ label: 'Read latest memory', onClick: onRead }}
    />
  );
}
