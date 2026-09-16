import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';

import {
  memoryCreate,
  memoryDelete,
  memoryGetStats,
  memoryList,
  memoryPin,
  memorySearch,
  memoryUpdate,
} from '../api.js';
import {
  EMPTY_STATS,
  type FilterKey,
  type MemoryApiStatus,
  type MemoryHit,
  type MemoryStatsPayload,
} from '../model/contracts.js';
import { useMemoryEvent } from './useMemoryEvent.js';

/** Memory data, native invalidation handling, and edit lifecycle for the Console screen. */
export function useMemoryRuntime() {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [hits, setHits] = useState<MemoryHit[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<MemoryApiStatus>('disabled');
  const [stats, setStats] = useState<MemoryStatsPayload['stats']>(EMPTY_STATS);
  const [showCreate, setShowCreate] = useState(false);
  const [createText, setCreateText] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  const selected = hits.find((hit) => hit.id === selectedId) ?? null;
  const visibleHits = useMemo(
    () => hits.filter((hit) => filter === 'all' || hit.kind === filter),
    [filter, hits],
  );

  const refreshList = useCallback(async () => {
    try {
      await memoryList(filter === 'all' ? undefined : { kinds: [filter] }, 20);
    } catch {
      setStatus('error');
    }
  }, [filter]);

  const doSearch = useCallback(async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || status === 'disabled') return;
    setLoading(true);
    try {
      await memorySearch(trimmed, filter === 'all' ? undefined : filter);
    } catch {
      setLoading(false);
      setStatus('error');
    }
  }, [filter, status]);

  useMemoryEvent('memory:result', (payload) => {
    setHits(payload.hits);
    setStatus(payload.status ?? 'ready');
    setLoading(false);
    setSelectedId((current) =>
      current && payload.hits.some((hit) => hit.id === current)
        ? current
        : payload.hits[0]?.id ?? null,
    );
  });

  useMemoryEvent('memory:list', (payload) => {
    setHits(payload.nodes);
    setStatus(payload.status ?? 'ready');
    setLoading(false);
    setSelectedId((current) =>
      current && payload.nodes.some((hit) => hit.id === current)
        ? current
        : payload.nodes[0]?.id ?? null,
    );
  });

  useMemoryEvent('memory:item', (payload) => {
    setStatus(payload.status ?? 'ready');
    const node = payload.node;
    if (!node) return;
    setHits((current) =>
      current.some((hit) => hit.id === node.id)
        ? current.map((hit) => (hit.id === node.id ? node : hit))
        : [node, ...current],
    );
    setSelectedId(node.id);
  });

  useMemoryEvent('memory:stats', (payload) => {
    setStats(payload.stats);
    setStatus(payload.status ?? 'ready');
  });

  useMemoryEvent('memory:changed', (payload) => {
    setStatus(payload.status ?? 'ready');
    if (query.trim()) void doSearch(query);
    else void refreshList();
    void memoryGetStats();
  });

  const handleSubmit = useCallback((event: FormEvent): void => {
    event.preventDefault();
    void doSearch(query);
  }, [doSearch, query]);

  const handleDelete = useCallback(async (id: string): Promise<void> => {
    await memoryDelete(id);
    setHits((current) => current.filter((hit) => hit.id !== id));
    setSelectedId((current) => (current === id ? null : current));
  }, []);

  const handlePin = useCallback(async (hit: MemoryHit): Promise<void> => {
    await memoryPin(hit.id, !hit.tags.includes('pinned'));
  }, []);

  const startEdit = useCallback((hit: MemoryHit): void => {
    setSelectedId(hit.id);
    setEditingId(hit.id);
    setEditText(hit.text);
  }, []);

  const cancelEdit = useCallback((): void => {
    setEditingId(null);
    setEditText('');
  }, []);

  const saveEdit = useCallback(async (): Promise<void> => {
    if (!editingId || !editText.trim()) return;
    await memoryUpdate(editingId, { text: editText.trim() });
    cancelEdit();
  }, [cancelEdit, editText, editingId]);

  const handleCreate = useCallback(async (): Promise<void> => {
    const text = createText.trim();
    if (!text || status === 'disabled') return;
    await memoryCreate({
      kind: 'fact',
      text,
      source: { kind: 'user' },
      scope: { kind: 'user', userId: 'local-user' },
      entities: [],
      tags: [],
      importance: 0.5,
      refs: [],
      provenance: { createdFrom: 'console' },
    });
    setCreateText('');
    setShowCreate(false);
  }, [createText, status]);

  useEffect(() => {
    void memoryGetStats();
    void refreshList();
  }, [refreshList]);

  return {
    cancelEdit,
    createText,
    doSearch,
    editText,
    editingId,
    filter,
    handleCreate,
    handleDelete,
    handlePin,
    handleSubmit,
    hits,
    loading,
    query,
    saveEdit,
    selected,
    selectedId,
    setCreateText,
    setEditText,
    setFilter,
    setQuery,
    setSelectedId,
    setShowCreate,
    showCreate,
    startEdit,
    stats,
    status,
    visibleHits,
  };
}

export type MemoryRuntime = ReturnType<typeof useMemoryRuntime>;
