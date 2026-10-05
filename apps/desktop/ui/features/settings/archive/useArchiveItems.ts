import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '../../../entities/workspace/model/workspace.js';
import type { TaskPage } from '../../../entities/harness/model/tasks.js';
import { loadArchivedWorkspace } from '../../../platform/tauri/projects/workspace.js';
import { deleteArchivedWorktree, restoreArchivedWorktree } from '../../../platform/tauri/projects/archive.js';
import {
  deleteArchivedTask,
  loadArchivedTasks,
  restoreArchivedTask,
} from '../../../platform/tauri/harness/tasks.js';
import {
  archiveItems,
  type ArchiveFilter,
  type ArchiveItem,
} from './model/archive-items.js';
import { useArchiveTaskPaging } from './useArchiveTaskPaging.js';
import { archiveRestoreErrorCopy } from '../../../platform/tauri/projects/archive-errors.js';

/** Selection always covers the visible collection and snapshots its typed IDs. */
export function useArchiveItems() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [taskPage, setTaskPage] = useState<TaskPage | null>(null);
  const [filter, setFilter] = useState<ArchiveFilter>('all');
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<ArchiveItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const mounted = useRef(false);
  const mutating = useRef(false);
  const { paging, loadingMore, loadMore } = useArchiveTaskPaging({
    taskPage, setTaskPage, mutating, mounted, setError,
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setWorkspace(null);
    setTaskPage(null);
    setError(null);
    setSelected(new Set());
    Promise.all([loadArchivedWorkspace(), loadArchivedTasks()]).then(
      ([trees, tasks]) => {
        if (!cancelled) {
          setWorkspace(trees);
          setTaskPage(tasks);
        }
      },
      () => {
        if (!cancelled) setError('Could not load archived items. Try again.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [revision]);

  const items = workspace
    ? archiveItems(workspace, taskPage?.tasks ?? []).filter(
        (item) => filter === 'all' || item.kind === filter,
      )
    : [];
  const blocked = () => mutating.current || paging.current;
  const forget = (item: ArchiveItem) => {
    if (!mounted.current) return;
    if (item.kind === 'task')
      setTaskPage((current) => current && {
        ...current, tasks: current.tasks.filter((task) => task.conversationId !== item.id),
      });
    else
      setWorkspace((current) => current && {
        ...current, threads: current.threads.filter((thread) => thread.id !== item.id),
      });
    setSelected((current) => {
      const next = new Set(current);
      next.delete(item.key);
      return next;
    });
  };
  const changeFilter = (value: ArchiveFilter) => {
    if (blocked()) return;
    setFilter(value);
    setSelected(new Set());
    setConfirming([]);
  };
  const toggle = (key: string) => {
    if (blocked()) return;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const selectAll = () => {
    if (blocked()) return;
    setSelected((current) =>
      current.size === items.length
        ? new Set()
        : new Set(items.map((item) => item.key)),
    );
  };
  const requestDelete = (keys: string[]) => {
    if (!blocked())
      setConfirming(items.filter((item) => keys.includes(item.key)));
  };
  const confirmDelete = async () => {
    if (blocked() || !confirming.length) return;
    const captured = [...confirming];
    mutating.current = true;
    setConfirming([]);
    setBusy(true);
    setError(null);
    const failed: ArchiveItem[] = [];
    for (const item of captured) {
      try {
        if (item.kind === 'task') await deleteArchivedTask(item.id);
        else await deleteArchivedWorktree(item.id);
        forget(item);
      } catch {
        failed.push(item);
      }
    }
    mutating.current = false;
    if (!mounted.current) return;
    setBusy(false);
    if (failed.length) {
      setSelected(new Set(failed.map((item) => item.key)));
      setError(
        `Could not delete ${failed.length === 1 ? 'one item' : `${failed.length} items`}. Try again.`,
      );
    }
  };
  const unarchive = async (key: string) => {
    const item = items.find((candidate) => candidate.key === key);
    if (blocked() || !item) return;
    if (item.folderMissing) {
      setError('This work tree has no saved files to restore. Its chat history has been kept.');
      return;
    }
    mutating.current = true;
    setBusy(true);
    setRestoringKey(key);
    setError(null);
    try {
      if (item.kind === 'task') await restoreArchivedTask(item.id);
      else await restoreArchivedWorktree(item.id);
      forget(item);
    } catch (error) {
      if (mounted.current) setError(archiveRestoreErrorCopy(error));
    } finally {
      mutating.current = false;
      if (mounted.current) {
        setBusy(false);
        setRestoringKey(null);
      }
    }
  };

  return {
    workspace,
    items,
    filter,
    changeFilter,
    error,
    selected,
    confirming,
    busy,
    restoringKey,
    unarchive,
    loadingMore,
    hasMore: filter !== 'project' && Boolean(taskPage?.nextCursor),
    loadMore,
    toggle,
    selectAll,
    requestDelete,
    confirmDelete,
    cancelDelete: () => setConfirming([]),
    retry: () => {
      if (!blocked()) setRevision((value) => value + 1);
    },
  };
}
