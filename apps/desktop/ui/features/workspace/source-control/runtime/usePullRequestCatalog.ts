import { useCallback, useEffect, useRef, useState } from 'react';
import { getPullRequestCatalog } from '../../../../platform/tauri/git/pull-requests.js';
import type { PullRequestCatalogPage } from '../../../../platform/tauri/git/pull-request-types.js';
import { sourceControlError } from '../model/error-copy.js';

/** Catalog reads belong to one native repository identity and start only on picker open. */
export function usePullRequestCatalog(rootPath: string, repositoryKey: string | null, open: boolean) {
  const [page, setPage] = useState<PullRequestCatalogPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = useRef(0);
  const flight = useRef<symbol | null>(null);
  const loaded = useRef(false);
  const lastCursor = useRef<string | null>(null);
  const identity = rootPath + '\0' + repositoryKey;
  const latest = useRef(identity);
  latest.current = identity;
  const load = useCallback(
    async (cursor: string | null = null, force = false) => {
      if (!repositoryKey || flight.current || (!cursor && loaded.current && !force)) return;
      const token = Symbol('pr-catalog');
      lastCursor.current = cursor;
      const generation = owner.current;
      flight.current = token;
      setLoading(true);
      setError(null);
      try {
        const next = await getPullRequestCatalog(rootPath, repositoryKey, cursor);
        if (generation !== owner.current || latest.current !== identity) return;
        loaded.current = true;
        setPage((current) => {
          const items = cursor ? [...(current?.items ?? []), ...next.items] : next.items;
          const seen = new Set<number>();
          return {
            ...next,
            items: items.filter((item) => {
              if (seen.has(item.number)) return false;
              seen.add(item.number);
              return true;
            }),
          };
        });
      } catch (reason) {
        if (generation === owner.current && latest.current === identity) setError(sourceControlError(reason));
      } finally {
        if (flight.current === token) flight.current = null;
        if (generation === owner.current && latest.current === identity) setLoading(false);
      }
    },
    [rootPath, repositoryKey, identity],
  );
  useEffect(() => {
    owner.current++;
    flight.current = null;
    loaded.current = false;
    lastCursor.current = null;
    setPage(null);
    setError(null);
    setLoading(false);
    return () => {
      owner.current++;
    };
  }, [identity]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  return {
    page,
    loading,
    error,
    retry: () => load(lastCursor.current, true),
    loadMore: () => (page?.pageInfo.endCursor ? load(page.pageInfo.endCursor) : Promise.resolve()),
  };
}
