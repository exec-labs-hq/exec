import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { TaskPage } from '../../../entities/harness/model/tasks.js';
import { loadArchivedTasks } from '../../../platform/tauri/harness/tasks.js';

/** Bounded paging shares the mutation fence with delete and restore actions. */
export function useArchiveTaskPaging({
  taskPage,
  setTaskPage,
  mutating,
  mounted,
  setError,
}: {
  taskPage: TaskPage | null;
  setTaskPage: Dispatch<SetStateAction<TaskPage | null>>;
  mutating: MutableRefObject<boolean>;
  mounted: MutableRefObject<boolean>;
  setError: Dispatch<SetStateAction<string | null>>;
}) {
  const paging = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMore = async () => {
    const cursor = taskPage?.nextCursor;
    if (mutating.current || paging.current || !cursor) return;
    paging.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await loadArchivedTasks(cursor);
      if (mounted.current)
        setTaskPage((current) => ({
          ...page,
          tasks: [
            ...new Map(
              [...(current?.tasks ?? []), ...page.tasks].map((task) => [task.conversationId, task]),
            ).values(),
          ],
        }));
    } catch {
      if (mounted.current) setError('Could not load more archived tasks. Try again.');
    } finally {
      paging.current = false;
      if (mounted.current) setLoadingMore(false);
    }
  };
  return { paging, loadingMore, loadMore };
}
