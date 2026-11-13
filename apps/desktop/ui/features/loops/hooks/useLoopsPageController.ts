import { useEffect, useMemo, useRef, useState } from 'react';

import { useLoops } from './useLoopsIndex.js';
import {
  loopProjectOptions,
  visibleLoops,
} from '../model/loop-index-filters.js';

/** Index-local state and derived results. Route actions remain explicit screen inputs. */
export function useLoopsPageController(projectId: string | null) {
  const { loops: allLoops, status, refresh } = useLoops();
  // Opening the page on a failed load retries once. LoopsProvider owns the first load, so only a
  // status that is already 'error' at mount is retried here; later errors show the Try again banner.
  const checkedOnMount = useRef(false);
  useEffect(() => {
    if (checkedOnMount.current) return;
    checkedOnMount.current = true;
    if (status === 'error') void refresh();
  }, [status, refresh]);
  const loops = useMemo(
    () => (projectId ? allLoops.filter((loop) => loop.projectId === projectId) : allLoops),
    [allLoops, projectId],
  );
  const [query, setQuery] = useState('');
  const projects = useMemo(() => loopProjectOptions(allLoops), [allLoops]);
  const visible = useMemo(
    () => visibleLoops({ loops, query }),
    [loops, query],
  );

  return {
    allLoops,
    loops,
    projects,
    query,
    refresh,
    status,
    visible,
    setQuery,
  };
}
