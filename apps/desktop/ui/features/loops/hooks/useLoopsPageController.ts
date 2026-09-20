import { useMemo, useState } from 'react';

import { useLoops } from './useLoopsIndex.js';
import {
  loopProjectOptions,
  visibleLoops,
} from '../model/loop-index-filters.js';

/** Index-local state and derived results. Route actions remain explicit screen inputs. */
export function useLoopsPageController(projectId: string | null) {
  const { loops: storedLoops, status } = useLoops();
  const allLoops = useMemo(
    () => storedLoops,
    [storedLoops],
  );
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
    status,
    visible,
    setQuery,
  };
}
