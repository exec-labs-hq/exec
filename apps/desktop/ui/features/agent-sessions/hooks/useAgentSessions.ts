import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  AgentSessionCatalogPage,
  AgentSessionReason,
  AgentSessionSummary,
  IntegrationCoverage,
} from '../../../entities/agent-session/model/contracts.js';
import {
  agentSessionCatalogPage,
  agentSessionCatalogRefresh,
} from '../../../platform/tauri/harness/agent-sessions.js';
import { reasonOf } from '../model/copy.js';

const SNAPSHOT_TTL_MS = 30_000;
const PAGE_SIZE = 50;

export interface AgentSessionsView {
  rows: AgentSessionSummary[];
  coverage: IntegrationCoverage[];
  initialLoading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  failure: AgentSessionReason | null;
  partial: AgentSessionReason | null;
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
  const generationRef = useRef(0);
  const inFlightRef = useRef(false);
  const rowCountRef = useRef(0);
  rowCountRef.current = rows.length;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  const applyPage = useCallback((page: AgentSessionCatalogPage, mode: 'replace' | 'append') => {
    if (page.status === 'changed') {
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
        const existing =
          mode === 'first' ? await agentSessionCatalogPage(repository, null, PAGE_SIZE) : null;
        if (generation !== generationRef.current) return;
        if (existing && existing.status !== 'uninitialized') {
          applyPage(existing, 'replace');
          const age = existing.updatedAt === null ? Infinity : Date.now() - existing.updatedAt * 1000;
          if (age < SNAPSHOT_TTL_MS) return;
          setRefreshing(true);
        }
        const page = await agentSessionCatalogRefresh(repository, threadIdRef.current, PAGE_SIZE);
        if (generation !== generationRef.current) return;
        applyPage(page, 'replace');
      } catch (error) {
        if (generation !== generationRef.current) return;
        const reason = reasonOf(error);
        if (rowCountRef.current > 0) {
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
