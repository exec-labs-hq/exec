/**
 * The Agent sessions state machine.
 *
 * Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
 *
 * Three properties this hook exists to guarantee:
 *
 * 1. A refresh never destroys rows a person can still read. Failures downgrade
 *    the header, not the list.
 * 2. A result from a repository the person has left is discarded, not merged.
 *    That is decided by a generation counter rather than by cancellation
 *    timing, because timing is not a correctness mechanism.
 * 3. Staleness is a fact about the snapshot, not a timer that rebuilds it
 *    underneath somebody. The native catalog only rebuilds when this hook asks
 *    it to, and this hook only asks while the list is idle.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  agentSessionCatalogPage,
  agentSessionCatalogRefresh,
  type AgentSessionCatalogPage,
  type IntegrationCoverage,
  type AgentSessionReason,
  type AgentSessionSummary,
} from '../../shared/ipc.js';
import { reasonOf } from './agent-session-copy.js';

/** How long a snapshot is trusted before an idle panel refreshes it. */
const SNAPSHOT_TTL_MS = 30_000;

/** Rows requested per page. Native clamps this; it is not authority. */
const PAGE_SIZE = 50;

export interface AgentSessionsView {
  rows: AgentSessionSummary[];
  /** Exactly one entry for every enabled integration once a refresh completes. */
  coverage: IntegrationCoverage[];
  /** True only before anything has ever been painted for this repository. */
  initialLoading: boolean;
  /** True while a refresh runs with rows already on screen. */
  refreshing: boolean;
  loadingMore: boolean;
  /** Set only when there is nothing to show. */
  failure: AgentSessionReason | null;
  /** Set when rows are usable but incomplete. */
  partial: AgentSessionReason | null;
  /** True when the rows on screen survived a failed refresh. */
  stale: boolean;
  updatedAt: number | null;
  total: number;
  hasMore: boolean;
  refresh: () => void;
  loadMore: () => void;
}

export function useAgentSessions(
  repositoryId: string | null,
  threadId: string | null,
): AgentSessionsView {
  const [rows, setRows] = useState<AgentSessionSummary[]>([]);
  const [coverage, setCoverage] = useState<IntegrationCoverage[]>([]);
  const [initialLoading, setInitialLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failure, setFailure] = useState<AgentSessionReason | null>(null);
  const [partial, setPartial] = useState<AgentSessionReason | null>(null);
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);

  /** Bumped whenever the repository changes. Late results check it. */
  const generationRef = useRef(0);
  const inFlightRef = useRef(false);
  const rowCountRef = useRef(0);
  rowCountRef.current = rows.length;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  const applyPage = useCallback((page: AgentSessionCatalogPage, mode: 'replace' | 'append') => {
    if (page.status === 'changed') {
      // The snapshot behind the cursor is gone. Keep what is on screen and stop
      // paging rather than restarting the list under the person's scroll.
      setCursor(null);
      return;
    }
    setRows((current) => {
      if (mode === 'replace') return page.rows;
      const known = new Set(current.map((row) => row.id));
      return [...current, ...page.rows.filter((row) => !known.has(row.id))];
    });
    setCursor(page.nextCursor);
    setCoverage(page.coverage);
    setUpdatedAt(page.updatedAt);
    setTotal(page.total);
    setStale(false);
    setFailure(page.status === 'failed' ? page.reason ?? 'internal' : null);
    setPartial(page.status === 'partial' ? page.reason ?? null : null);
  }, []);

  const load = useCallback(
    async (mode: 'first' | 'refresh' | 'more'): Promise<void> => {
      const repository = repositoryId;
      if (!repository || inFlightRef.current) return;
      if (mode === 'more' && cursor === null) return;

      const generation = generationRef.current;
      inFlightRef.current = true;
      if (mode === 'first') setInitialLoading(rowCountRef.current === 0);
      if (mode === 'refresh') setRefreshing(true);
      if (mode === 'more') setLoadingMore(true);

      try {
        if (mode === 'more') {
          const page = await agentSessionCatalogPage(repository, cursor, PAGE_SIZE);
          if (generation !== generationRef.current) return;
          if (page.status === 'changed') {
            const refreshed = await agentSessionCatalogRefresh(repository, threadIdRef.current, PAGE_SIZE);
            if (generation !== generationRef.current) return;
            applyPage(refreshed, 'replace');
            return;
          }
          applyPage(page, 'append');
          return;
        }

        // A first load reads whatever snapshot already exists - which is
        // instant after a repository switch back - and only scans when there
        // is none.
        const existing =
          mode === 'first' ? await agentSessionCatalogPage(repository, null, PAGE_SIZE) : null;
        if (generation !== generationRef.current) return;
        if (existing && existing.status !== 'uninitialized') {
          applyPage(existing, 'replace');
          const age = existing.updatedAt === null ? Infinity : Date.now() - existing.updatedAt * 1000;
          if (age < SNAPSHOT_TTL_MS) return;
          // Fall through to a quiet refresh of a snapshot that is old enough to
          // be worth rebuilding, with its rows already on screen.
          setRefreshing(true);
        }

        const page = await agentSessionCatalogRefresh(repository, threadIdRef.current, PAGE_SIZE);
        if (generation !== generationRef.current) return;
        applyPage(page, 'replace');
      } catch (error) {
        if (generation !== generationRef.current) return;
        const reason = reasonOf(error);
        if (rowCountRef.current > 0) {
          // Rows survive. The person is told the list is old, not shown an
          // empty rail where their history used to be.
          setStale(true);
          setPartial(reason);
        } else {
          setFailure(reason);
        }
      } finally {
        if (generation === generationRef.current) {
          inFlightRef.current = false;
          setInitialLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [repositoryId, cursor, applyPage],
  );

  // A repository owns its own list. Switching discards rows, cursor, and any
  // in-flight result rather than blending two histories.
  useEffect(() => {
    generationRef.current += 1;
    inFlightRef.current = false;
    setRows([]);
    setCoverage([]);
    setCursor(null);
    setFailure(null);
    setPartial(null);
    setStale(false);
    setUpdatedAt(null);
    setTotal(0);
    setInitialLoading(Boolean(repositoryId));
    if (repositoryId) void load('first');
    // `load` depends on the cursor, which changes as pages arrive; re-running
    // this effect for that would reset the list mid-scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repositoryId]);

  return {
    rows,
    coverage,
    initialLoading,
    refreshing,
    loadingMore,
    failure,
    partial,
    stale,
    updatedAt,
    total,
    hasMore: cursor !== null,
    refresh: useCallback(() => void load('refresh'), [load]),
    loadMore: useCallback(() => void load('more'), [load]),
  };
}
