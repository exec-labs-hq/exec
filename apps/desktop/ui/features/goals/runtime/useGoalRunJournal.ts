import { useCallback, useEffect, useRef, useState } from 'react';
import { goalTabReadJournal } from '../api/goal-tab.js';
import type { GoalTabJournalEntry } from '../model/goal-tab.js';

export interface GoalRunJournalState {
  entries: GoalTabJournalEntry[];
  status: 'loading' | 'ready' | 'error';
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
}

/** Reads the append-only journal in the daemon-enforced pages of at most 50 entries. */
export function useGoalRunJournal(runId: string | null): GoalRunJournalState {
  const [entries, setEntries] = useState<GoalTabJournalEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [status, setStatus] = useState<GoalRunJournalState['status']>('loading');
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    if (!runId) {
      setEntries([]);
      setNext(null);
      setStatus('ready');
      return;
    }
    setEntries([]);
    setNext(null);
    setStatus('loading');
    void goalTabReadJournal(runId)
      .then((page) => {
        if (current !== generation.current) return;
        setEntries(page.entries);
        setNext(page.next);
        setStatus('ready');
      })
      .catch(() => {
        if (current !== generation.current) return;
        setEntries([]);
        setNext(null);
        setStatus('error');
      });
  }, [runId]);

  const loadMore = useCallback(async (): Promise<void> => {
    if (!runId || !next || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true);
    try {
      const page = await goalTabReadJournal(runId, next);
      if (current !== generation.current) return;
      setEntries((existing) => appendEntries(existing, page.entries));
      setNext(page.next);
    } catch {
      // The already-read durable history remains visible and can be retried.
    } finally {
      if (current === generation.current) setLoadingMore(false);
    }
  }, [loadingMore, next, runId]);

  return { entries, status, hasMore: next !== null, loadingMore, loadMore };
}

function appendEntries(
  existing: readonly GoalTabJournalEntry[],
  next: readonly GoalTabJournalEntry[],
): GoalTabJournalEntry[] {
  const seen = new Set(existing.map((entry) => entry.sequence));
  return [...existing, ...next.filter((entry) => !seen.has(entry.sequence))];
}
