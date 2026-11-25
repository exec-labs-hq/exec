import { useCallback, useEffect, useRef, useState } from 'react';

import {
  browserHistoryClear,
  browserHistoryDelete,
  browserHistoryList,
  type BrowserHistoryEntry,
} from '../../../platform/tauri/browser-data.js';

const PAGE_SIZE = 100;
const SEARCH_DELAY_MS = 150;

/**
 * History for Settings: newest first, searchable, one page at a time.
 *
 * Each load carries a sequence number so a slow, stale search result can never
 * replace a newer one.
 */
export function useBrowsingHistory(open: boolean) {
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<BrowserHistoryEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  const load = useCallback((text: string, beforeMs: number | undefined): void => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    void browserHistoryList({ query: text, ...(beforeMs === undefined ? {} : { beforeMs }), limit: PAGE_SIZE })
      .then((page) => {
        if (current !== sequence.current) return;
        setEntries((rows) => (beforeMs === undefined ? page : [...rows, ...page]));
        setHasMore(page.length === PAGE_SIZE);
      })
      .catch(() => { if (current === sequence.current) setError('Exec could not load your history. Try again.'); })
      .finally(() => { if (current === sequence.current) setLoading(false); });
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => load(query, undefined), query ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [open, query, load]);

  useEffect(() => {
    if (!open) {
      sequence.current += 1;
      setQuery('');
    }
  }, [open]);

  const loadMore = useCallback((): void => {
    const last = entries[entries.length - 1];
    if (last) load(query, last.lastVisitMs);
  }, [entries, load, query]);

  const remove = useCallback((entry: BrowserHistoryEntry): void => {
    setEntries((rows) => rows.filter((row) => row.url !== entry.url));
    void browserHistoryDelete(entry.url).catch(() => {
      setError('Could not remove that page. Try again.');
      load(query, undefined);
    });
  }, [load, query]);

  const clearAll = useCallback(async (): Promise<boolean> => {
    setError(null);
    try {
      await browserHistoryClear();
      setEntries([]);
      setHasMore(false);
      return true;
    } catch {
      setError('Could not clear browsing history. Try again.');
      return false;
    }
  }, []);

  return { query, setQuery, entries, hasMore, loading, error, loadMore, remove, clearAll };
}
