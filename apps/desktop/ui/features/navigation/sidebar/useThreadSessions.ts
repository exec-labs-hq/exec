import { useCallback, useEffect, useRef, useState } from 'react';

import { orchestrationThreadSessions } from '../../orchestration/api/sessions.js';
import { EMPTY_SESSIONS, type ThreadSessions } from '../../orchestration/model/sessions.js';
import { onHarnessEvent } from '../../../platform/tauri/harness/events.js';
import { on } from '../../../platform/tauri/events.js';

/** Harness events arrive per token; a refresh at most this often is plenty. */
const REFRESH_DEBOUNCE_MS = 1000;

export interface ThreadSessionsState extends ThreadSessions {
  error?: boolean;
  retry?: () => Promise<void>;
}

/**
 * The real sessions of one workspace, kept current by events.
 *
 * A change to a delegated worker or a message re-reads at once. A plain chat
 * starting or finishing a turn arrives as harness traffic, which is debounced so
 * a streaming reply costs one read a second at most. A late reply from a
 * workspace the row has since left is dropped. `limit` asks for more than the sidebar's few.
 */
export function useThreadSessions(threadId: string | null, limit?: number): ThreadSessionsState {
  const [sessions, setSessions] = useState<ThreadSessions>(EMPTY_SESSIONS);
  const [error, setError] = useState(false);
  const readRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (!threadId) {
      readRef.current = null;
      setSessions(EMPTY_SESSIONS);
      setError(false);
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    setError(false);
    const read = (): Promise<void> =>
      orchestrationThreadSessions(threadId, limit).then(
        (next) => {
          if (!cancelled) {
            setSessions(next);
            setError(false);
          }
        },
        () => {
          // A failed read keeps the last honest answer and marks failure for empty dialogs.
          if (!cancelled) setError(true);
        },
      );
    readRef.current = read;
    const readSoon = (): void => {
      if (timer === undefined) {
        timer = window.setTimeout(() => {
          timer = undefined;
          void read();
        }, REFRESH_DEBOUNCE_MS);
      }
    };
    const forThread = (payload: { threadId: string }): void => {
      if (payload.threadId === threadId) void read();
    };
    void read();
    const unlisten = [
      on('exec://orchestration-changed', forThread),
      on('exec://orchestration-message', forThread),
      onHarnessEvent((event) => {
        const kind = event.event?.kind;
        if (kind === 'message_delta' || kind === 'reasoning_delta') return;
        readSoon();
      }),
    ];
    return () => {
      cancelled = true;
      if (readRef.current === read) readRef.current = null;
      if (timer !== undefined) window.clearTimeout(timer);
      for (const pending of unlisten) void pending.then((off) => off(), () => undefined);
    };
  }, [threadId, limit]);

  const retry = useCallback(async (): Promise<void> => {
    setError(false);
    await readRef.current?.();
  }, []);

  return { ...sessions, error, retry };
}
