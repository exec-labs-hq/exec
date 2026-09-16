import { useMemo, useState } from 'react';

import { useLoops } from './useLoopsIndex.js';
import {
  loopProjectOptions,
  loopStateCounts,
  loopTypeCounts,
  visibleLoops,
  type LoopStateFilter,
  type LoopTypeFilter,
} from '../model/loop-index-filters.js';

/** Index-local state and derived results. Route actions remain explicit screen inputs. */
export function useLoopsPageController(projectId: string | null) {
  const { loops: allLoops, status } = useLoops();
  const loops = useMemo(
    () => (projectId ? allLoops.filter((loop) => loop.projectId === projectId) : allLoops),
    [allLoops, projectId],
  );
  const [query, setQuery] = useState('');
  const [state, setState] = useState<LoopStateFilter>('all');
  const [type, setType] = useState<LoopTypeFilter>('all');
  const [scope, setScope] = useState<'mine' | 'team'>('mine');
  const projects = useMemo(() => loopProjectOptions(allLoops), [allLoops]);
  const stateCounts = useMemo(() => loopStateCounts(loops), [loops]);
  const typeCounts = useMemo(() => loopTypeCounts(loops), [loops]);
  const visible = useMemo(
    () => visibleLoops({ loops, query, state, type }),
    [loops, query, state, type],
  );

  return {
    allLoops,
    loops,
    projects,
    query,
    scope,
    state,
    stateCounts,
    status,
    type,
    typeCounts,
    visible,
    setQuery,
    setScope,
    setState,
    setType,
  };
}
