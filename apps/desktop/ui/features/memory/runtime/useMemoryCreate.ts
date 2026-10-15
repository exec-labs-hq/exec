import { useCallback, useState } from 'react';
import type { MemoryListStatus, MemoryRecord } from '../model/types.js';

export interface UseMemoryCreateOptions {
  activeProjectId?: string | null;
  status: MemoryListStatus;
  query: string;
  setStatus: (status: MemoryListStatus) => void;
  setQuery: (query: string) => void;
  refreshList: () => Promise<void>;
  onSelectProject?: (projectId: string | null) => void;
  onMemoryCreated?: (memory: MemoryRecord) => void;
}

export function useMemoryCreate({
  activeProjectId,
  status,
  query,
  setStatus,
  setQuery,
  refreshList,
  onSelectProject,
  onMemoryCreated,
}: UseMemoryCreateOptions) {
  const [isCreating, setIsCreating] = useState(false);

  const openCreate = useCallback(() => setIsCreating(true), []);
  const closeCreate = useCallback(() => setIsCreating(false), []);

  const handleCreated = useCallback(async (saved: MemoryRecord) => {
    setIsCreating(false);
    // When "All projects" (activeProjectId == null) is selected, every project's memories are already
    // visible so no project switch is needed. When a specific project is active and the user saves a
    // memory into a different project, switch to that project so the new memory stays visible.
    const switchedProject = Boolean(
      onSelectProject
        && activeProjectId !== null
        && activeProjectId !== undefined
        && saved.scope_kind === 'project'
        && saved.scope_id
        && saved.scope_id !== activeProjectId,
    );
    if (switchedProject && saved.scope_id) {
      onSelectProject?.(saved.scope_id);
    }
    const resetStatus = status === 'archived';
    if (resetStatus) {
      setStatus('active');
    }
    const clearedQuery = query.trim() !== '';
    if (clearedQuery) {
      setQuery('');
    }
    if (!switchedProject && !resetStatus && !clearedQuery) {
      await refreshList();
    }
    onMemoryCreated?.(saved);
  }, [activeProjectId, onMemoryCreated, onSelectProject, query, refreshList, setQuery, setStatus, status]);

  return {
    isCreating,
    openCreate,
    closeCreate,
    handleCreated,
  };
}
