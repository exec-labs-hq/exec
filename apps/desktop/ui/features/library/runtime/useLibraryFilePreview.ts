import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readLibraryFilePreview } from '../api/catalogue.js';
import { normalizeLibraryPath, type LibraryProjectGroup } from '../model/filter-items.js';
import type { LibraryLocation } from '../model/types.js';

export const LIBRARY_FILE_TREE_BATCH = 45;

interface CachedFilePreview {
  updatedAt: number;
  content: string;
}

export function useLibraryFilePreview(
  groups: readonly LibraryProjectGroup[],
  locationByKey: ReadonlyMap<string, LibraryLocation>,
  scopeKey: string,
) {
  const allFiles = useMemo(() => groups.flatMap(g => g.items), [groups]);
  const [selectedId, setSelectedId] = useState<string | null>(allFiles[0]?.id ?? null);
  const [visibleLimit, setVisibleLimit] = useState(LIBRARY_FILE_TREE_BATCH);
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(new Set());
  const [collapsedCategories, setCollapsedCategories] = useState<ReadonlySet<string>>(new Set());
  const [cacheById, setCacheById] = useState<Readonly<Record<string, CachedFilePreview>>>({});
  const [loadingFileId, setLoadingFileId] = useState<string | null>(null);
  const [errorById, setErrorById] = useState<Readonly<Record<string, string>>>({});
  const [retryCount, setRetryCount] = useState(0);
  const treeScrollRef = useRef<HTMLDivElement>(null);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const prevScopeRef = useRef(scopeKey);
  const prevSelectedIdRef = useRef<string | null>(null);

  const selectedItem = useMemo(
    () => allFiles.find(f => f.id === selectedId) ?? allFiles[0] ?? null,
    [allFiles, selectedId],
  );
  const selectedItemId = selectedItem?.id ?? null;
  const cached = selectedItem ? cacheById[selectedItem.id] : undefined;
  const previewText = selectedItem
    ? selectedItem.content ?? (cached?.updatedAt === selectedItem.updatedAt ? cached.content : null)
    : null;
  const previewError = selectedItem && previewText === null ? errorById[selectedItem.id] ?? null : null;

  useEffect(() => {
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    setVisibleLimit(LIBRARY_FILE_TREE_BATCH);
  }, [scopeKey]);

  useEffect(() => {
    if (prevSelectedIdRef.current === selectedItemId) return;
    prevSelectedIdRef.current = selectedItemId;
    if (previewScrollRef.current) previewScrollRef.current.scrollTop = 0;
  }, [selectedItemId]);

  useEffect(() => {
    if (!selectedItem) return;
    if (selectedItem.content !== undefined || cached?.updatedAt === selectedItem.updatedAt) {
      setErrorById(prev => {
        if (!(selectedItem.id in prev)) return prev;
        const next = { ...prev };
        delete next[selectedItem.id];
        return next;
      });
      return;
    }
    const loc = locationByKey.get(selectedItem.locationKey);
    const rel = normalizeLibraryPath(selectedItem.relativePath);
    const fullPath = selectedItem.path ?? (loc && rel ? `${loc.path.replace(/\/+$/, '')}/${rel}` : null);
    if (!fullPath) return;
    let cancelled = false;
    const targetId = selectedItem.id;
    const targetUpdatedAt = selectedItem.updatedAt;
    setLoadingFileId(targetId);
    setErrorById(prev => {
      if (!(targetId in prev)) return prev;
      const next = { ...prev };
      delete next[targetId];
      return next;
    });
    void readLibraryFilePreview(fullPath)
      .then(content => {
        if (!cancelled) {
          setCacheById(prev => ({ ...prev, [targetId]: { updatedAt: targetUpdatedAt, content } }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setErrorById(prev => ({ ...prev, [targetId]: 'This file preview could not be loaded.' }));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFileId(cur => (cur === targetId ? null : cur));
      });
    return () => {
      cancelled = true;
    };
  }, [cached?.updatedAt, locationByKey, retryCount, selectedItem]);

  const retry = useCallback(() => setRetryCount(c => c + 1), []);

  return {
    allFiles,
    selectedItem,
    setSelectedId,
    visibleLimit,
    setVisibleLimit,
    collapsedProjects,
    setCollapsedProjects,
    collapsedCategories,
    setCollapsedCategories,
    previewText,
    previewError,
    loadingPreview: Boolean(selectedItem && loadingFileId === selectedItem.id && previewText === null),
    retry,
    treeScrollRef,
    previewScrollRef,
  };
}
