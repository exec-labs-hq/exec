import { useCallback, useEffect, useRef, useState } from 'react';
import { sourceControlError } from '../model/error-copy.js';
import { getGitWorkspaceHistory } from '../../../../platform/tauri/git/source-control.js';
import type { GitHistoryPage } from '../../../../platform/tauri/git/source-control-types.js';

export function useGitHistory(rootPath: string, head: string | null, allRefs: boolean) {
  const [page, setPage] = useState<GitHistoryPage>({ commits: [], hasMore: false, head });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const flight = useRef<symbol | null>(null);
  const identity = `${rootPath}:${head}:${allRefs}`;
  const latest = useRef(identity);
  latest.current = identity;
  const load = useCallback(
    async (skip: number) => {
      if (flight.current) return;
      const token = Symbol('history');
      const owner = generation.current;
      flight.current = token;
      setLoading(true);
      setError(null);
      try {
        const result = await getGitWorkspaceHistory(rootPath, { skip, limit: 30, allRefs, expectedHead: head });
        if (owner === generation.current && latest.current === identity)
          setPage((current) => {
            const known = new Set(current.commits.map((commit) => commit.oid));
            const merged = skip
              ? [...current.commits, ...result.commits.filter((commit) => !known.has(commit.oid))]
              : result.commits;
            return {
              ...result,
              hasMore: result.hasMore && merged.length <= 10_000,
              commits: merged,
            };
          });
      } catch (reason) {
        if (owner === generation.current && latest.current === identity) setError(sourceControlError(reason));
      } finally {
        if (flight.current === token) flight.current = null;
        if (owner === generation.current && latest.current === identity) setLoading(false);
      }
    },
    [rootPath, head, allRefs, identity],
  );
  useEffect(() => {
    generation.current++;
    flight.current = null;
    setPage({ commits: [], hasMore: false, head });
    void load(0);
    return () => {
      generation.current++;
    };
  }, [load, head]);
  return { page, loading, error, refresh: () => load(0), loadMore: () => load(page.commits.length) };
}
