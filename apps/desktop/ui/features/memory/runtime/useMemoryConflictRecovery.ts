import { useState } from 'react';

/** Refresh the original read reference only after the person requests it. */
export function useMemoryConflictRecovery(readLatest: () => Promise<void>) {
  const [needsRead, setNeedsRead] = useState(false);
  const [reading, setReading] = useState(false);
  const [hasRead, setHasRead] = useState(false);
  const capture = (cause: unknown) => {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'conflict') {
      setNeedsRead(true);
      setHasRead(false);
    }
  };
  const refresh = async () => {
    setReading(true);
    try {
      await readLatest();
      setNeedsRead(false);
      setHasRead(true);
    } finally {
      setReading(false);
    }
  };
  const reset = () => { setNeedsRead(false); setHasRead(false); };
  return { needsRead, reading, hasRead, capture, refresh, reset };
}
