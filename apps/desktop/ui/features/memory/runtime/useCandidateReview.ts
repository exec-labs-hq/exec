import { useCallback, useEffect, useRef, useState } from 'react';
import {
  approveCandidate,
  dismissCandidate,
  getMemory,
  listCandidates,
  updateCandidate,
} from '../api/client.js';
import type {
  CandidateRelation,
  MemoryCandidateRecord,
  MemoryScopeKind,
  NoteReadRef,
} from '../model/types.js';
import { useMemoryWriteIntent } from './useMemoryWriteIntent.js';

export interface UseCandidateReviewResult {
  candidates: MemoryCandidateRecord[];
  pendingCount: number;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  approve: (
    candidateId: string,
    updates?: {
      title?: string;
      body?: string;
      scope_kind?: MemoryScopeKind;
      scope_id?: string | null;
      relation?: CandidateRelation;
      target_memory_id?: string;
      read_ref?: NoteReadRef;
      operation_id?: string;
    },
  ) => Promise<void>;
  dismiss: (candidateId: string) => Promise<void>;
  update: (
    candidateId: string,
    updates: {
      title: string;
      body: string;
      scope_kind: MemoryScopeKind;
      scope_id?: string | null;
    },
  ) => Promise<void>;
}

export interface UseCandidateReviewOptions {
  projectId?: string | null;
}

export function useCandidateReview({ projectId }: UseCandidateReviewOptions = {}): UseCandidateReviewResult {
  const operationId = useMemoryWriteIntent();
  const selectedProjectId = projectId ?? null;
  const [candidates, setCandidates] = useState<MemoryCandidateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedProjectId, setLoadedProjectId] = useState<string | null | undefined>();
  const requestSequence = useRef(0);

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current;
    try {
      setLoading(true);
      setLoadingMore(false);
      setError(null);
      const data = await listCandidates({
        status: 'pending',
        project_id: selectedProjectId,
        limit: 100,
      });
      if (sequence !== requestSequence.current) return;
      setCandidates(data?.candidates ?? []);
      setNextCursor(data?.next_cursor ?? null);
      setLoadedProjectId(selectedProjectId);
    } catch (err) {
      if (sequence !== requestSequence.current) return;
      setCandidates([]);
      setNextCursor(null);
      setLoadedProjectId(selectedProjectId);
      setError(err instanceof Error ? err.message : 'Failed to load candidates');
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [selectedProjectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const currentProject = loadedProjectId === selectedProjectId;
  const loadMore = useCallback(async () => {
    if (!currentProject || !nextCursor || loading || loadingMore) return;
    const sequence = ++requestSequence.current;
    try {
      setLoadingMore(true);
      setError(null);
      const page = await listCandidates({
        status: 'pending',
        project_id: selectedProjectId,
        limit: 100,
        cursor: nextCursor,
      });
      if (sequence !== requestSequence.current) return;
      setCandidates((current) => [...current, ...page.candidates]);
      setNextCursor(page.next_cursor ?? null);
    } catch (cause) {
      if (sequence === requestSequence.current) {
        setError(cause instanceof Error ? cause.message : 'Failed to load candidates');
      }
    } finally {
      if (sequence === requestSequence.current) setLoadingMore(false);
    }
  }, [currentProject, loading, loadingMore, nextCursor, selectedProjectId]);

  const approve = useCallback(
    async (
      candidateId: string,
      updates?: {
        title?: string;
        body?: string;
        scope_kind?: MemoryScopeKind;
        scope_id?: string | null;
        relation?: CandidateRelation;
        target_memory_id?: string;
      read_ref?: NoteReadRef;
      operation_id?: string;
      },
    ) => {
      const sequence = requestSequence.current;
      const prev = candidates;
      setCandidates((curr) => curr.filter((c) => c.id !== candidateId));
      try {
        const candidate = candidates.find((item) => item.id === candidateId);
        const relation = updates?.relation ?? candidate?.relation;
        const targetId = updates?.target_memory_id ?? candidate?.target_memory_id;
        const readRef = updates?.read_ref ?? (relation !== 'new' && targetId
          ? (await getMemory(targetId, candidate?.scope_id)).memory.read_ref : undefined);
        const payload = { candidate_id: candidateId, ...updates,
          ...(readRef ? { read_ref: readRef } : {}) };
        await approveCandidate({ ...payload,
          operation_id: updates?.operation_id ?? operationId(payload) });
      } catch (err) {
        if (sequence === requestSequence.current) setCandidates(prev);
        throw err;
      }
    },
    [candidates, operationId],
  );

  const dismiss = useCallback(
    async (candidateId: string) => {
      const sequence = requestSequence.current;
      const prev = candidates;
      setCandidates((curr) => curr.filter((c) => c.id !== candidateId));
      try {
        await dismissCandidate(candidateId);
      } catch (err) {
        if (sequence === requestSequence.current) setCandidates(prev);
        throw err;
      }
    },
    [candidates],
  );

  const update = useCallback(
    async (
      candidateId: string,
      updates: {
        title: string;
        body: string;
        scope_kind: MemoryScopeKind;
        scope_id?: string | null;
      },
    ) => {
      const sequence = requestSequence.current;
      const updated = await updateCandidate({
        candidate_id: candidateId,
        ...updates,
      });
      if (sequence === requestSequence.current) {
        setCandidates((curr) => curr.map((c) => (c.id === candidateId ? updated : c)));
      }
    },
    [],
  );

  const visibleCandidates = currentProject ? candidates : [];
  return {
    candidates: visibleCandidates,
    pendingCount: visibleCandidates.length,
    loading: loading || !currentProject,
    loadingMore,
    hasMore: currentProject && Boolean(nextCursor),
    error: currentProject ? error : null,
    refresh,
    loadMore,
    approve,
    dismiss,
    update,
  };
}
