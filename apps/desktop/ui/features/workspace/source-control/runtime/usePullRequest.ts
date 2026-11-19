import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getPullRequest,
  getPullRequestPage,
  runPullRequestAction,
} from '../../../../platform/tauri/git/pull-requests.js';
import type {
  PrCollection,
  PrPageInfo,
  PullRequestAction,
  PullRequestSnapshot,
} from '../../../../platform/tauri/git/pull-request-types.js';
import { sourceControlError, hasUnknownOutcome } from '../model/error-copy.js';
import { canRunPullRequestAction, canPagePullRequest } from '../model/hosted-providers.js';
import { appendPullRequestPage } from '../model/pull-request-pages.js';

export function usePullRequest(rootPath: string, number?: number) {
  const [snapshot, setSnapshot] = useState<PullRequestSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [providerUnavailable, setProviderUnavailable] = useState(false);
  const uncertain = useRef(false);
  const reconcileRequested = useRef(false);
  const [busy, setBusy] = useState(false);
  const owner = useRef(0);
  const loadedTarget = useRef<string | null>(null);
  const target = `${rootPath}:${number ?? 'current'}`;
  const targetRef = useRef(target);
  targetRef.current = target;
  const flight = useRef<symbol | null>(null);
  const pending = useRef(false);
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  const refresh = useCallback(async () => {
    if (flight.current) {
      pending.current = true;
      return;
    }
    const token = Symbol('pr-read');
    const generation = owner.current;
    flight.current = token;
    setLoading(true);
    setError(null);
    try {
      const next = await getPullRequest(rootPath, number);
      if (generation === owner.current && targetRef.current === target) {
        loadedTarget.current = target;
        if (reconcileRequested.current) {
          uncertain.current = false;
          reconcileRequested.current = false;
          setBlocked(false);
        }
        setSnapshot(next);
        setProviderUnavailable(false);
      }
    } catch (reason) {
      if (generation === owner.current && targetRef.current === target) {
        const unavailable =
          !!reason && typeof reason === 'object' && 'code' in reason && reason.code === 'provider_not_enabled';
        setProviderUnavailable(unavailable);
        if (unavailable) setSnapshot(null);
        setError(sourceControlError(reason));
      }
    } finally {
      if (flight.current === token) flight.current = null;
      if (generation === owner.current && targetRef.current === target) {
        setLoading(false);
        if (pending.current) {
          pending.current = false;
          void refreshRef.current();
        }
      }
    }
  }, [rootPath, number, target]);
  refreshRef.current = refresh;
  useEffect(() => {
    owner.current++;
    uncertain.current = false;
    reconcileRequested.current = false;
    setBlocked(false);
    setProviderUnavailable(false);
    flight.current = null;
    pending.current = false;
    loadedTarget.current = null;
    setSnapshot(null);
    setBusy(false);
    void refresh();
    return () => {
      owner.current++;
    };
  }, [refresh]);

  const run = async (action: PullRequestAction): Promise<boolean> => {
    if (uncertain.current || flight.current || loadedTarget.current !== target) return false;
    if (action.kind !== 'create' && action.number !== snapshot?.pullRequest?.number) return false;
    const repositoryKey = snapshot?.repositoryKey;
    if (!repositoryKey || !canRunPullRequestAction(snapshot, action)) {
      setError('Refresh this pull request or open it on its hosting website to continue.');
      return false;
    }
    const token = Symbol('pr-action');
    const generation = owner.current;
    flight.current = token;
    setBusy(true);
    setError(null);
    try {
      await runPullRequestAction(rootPath, action, repositoryKey);
      if (generation !== owner.current || targetRef.current !== target) return false;
      pending.current = true;
      return true;
    } catch (reason) {
      if (generation === owner.current && targetRef.current === target) {
        uncertain.current = hasUnknownOutcome(reason);
        setBlocked(uncertain.current);
        setError(`${sourceControlError(reason)} Your draft is kept.`);
      }
      return false;
    } finally {
      if (flight.current === token) flight.current = null;
      if (generation === owner.current && targetRef.current === target) {
        setBusy(false);
        if (pending.current) {
          pending.current = false;
          void refreshRef.current();
        }
      }
    }
  };
  const loadMore = async (collection: PrCollection, pageInfo: PrPageInfo, threadId?: string) => {
    const pr = snapshot?.pullRequest;
    const repositoryKey = snapshot?.repositoryKey;
    if (!repositoryKey || !canPagePullRequest(snapshot, collection)) return;
    if (!pr || flight.current || loadedTarget.current !== target || !pageInfo.hasNextPage || !pageInfo.endCursor)
      return;
    const token = Symbol('pr-page');
    const generation = owner.current;
    flight.current = token;
    setBusy(true);
    setError(null);
    try {
      const page = await getPullRequestPage(
        rootPath,
        {
          number: pr.number,
          collection,
          cursor: pageInfo.endCursor,
          threadId,
          ...(collection === 'checks' ? { headOid: pr.headRefOid } : {}),
        },
        repositoryKey,
      );
      if (generation === owner.current && targetRef.current === target)
        setSnapshot((current) =>
          current?.pullRequest?.number === pr.number
            ? { ...current, pullRequest: appendPullRequestPage(current.pullRequest, collection, page, threadId) }
            : current,
        );
    } catch (reason) {
      if (generation === owner.current && targetRef.current === target) setError(sourceControlError(reason));
    } finally {
      if (flight.current === token) flight.current = null;
      if (generation === owner.current && targetRef.current === target) {
        setBusy(false);
        if (pending.current) {
          pending.current = false;
          void refreshRef.current();
        }
      }
    }
  };
  const explicitRefresh = useCallback(async () => {
    if (uncertain.current) reconcileRequested.current = true;
    await refresh();
  }, [refresh]);
  return {
    snapshot,
    error,
    loading,
    blocked,
    providerUnavailable,
    busy,
    refresh: explicitRefresh,
    run,
    loadMore,
    dismissError: () => setError(null),
  };
}
