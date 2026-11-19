import { useCallback, useEffect, useRef, useState } from 'react';
import { getGitWorkspace, runGitWorkspaceAction } from '../../../../platform/tauri/git/source-control.js';
import type { GitWorkspaceAction, GitWorkspaceSnapshot } from '../../../../platform/tauri/git/source-control-types.js';
import { sourceControlError, hasUnknownOutcome } from '../model/error-copy.js';
import { createGitStatusRefreshController } from '../../changes/model/git-status-refresh.js';

export function useSourceControl(rootPath: string, onChanged: () => void) {
  const [snapshot, setSnapshot] = useState<GitWorkspaceSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const uncertain = useRef(false);
  const reconcileRequested = useRef(false);
  const [busy, setBusy] = useState(false);
  const identity = useRef(rootPath);
  identity.current = rootPath;
  const generation = useRef(0);
  const awaitingRefresh = useRef(false);
  const loadedRoot = useRef<string | null>(null);
  const mutation = useRef<symbol | null>(null);
  const refreshRef = useRef<() => void>(() => {});
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  useEffect(() => {
    const owner = ++generation.current;
    uncertain.current = false;
    reconcileRequested.current = false;
    setBlocked(false);
    awaitingRefresh.current = false;
    mutation.current = null;
    setBusy(false);
    loadedRoot.current = null;
    setSnapshot(null);
    setError(null);
    setLoading(true);
    const current = () => generation.current === owner && identity.current === rootPath;
    const controller = createGitStatusRefreshController({
      load: () => getGitWorkspace(rootPath),
      publish: (value) => {
        if (current()) {
          loadedRoot.current = rootPath;
          if (reconcileRequested.current) {
            uncertain.current = false;
            reconcileRequested.current = false;
            setBlocked(false);
            setError(null);
          }
          if (awaitingRefresh.current) {
            awaitingRefresh.current = false;
            setBusy(false);
          }
          setSnapshot(value);
          setLoading(false);
        }
      },
      reject: (reason) => {
        if (current()) {
          awaitingRefresh.current = false;
          setBusy(false);
          setError(sourceControlError(reason));
          setLoading(false);
        }
      },
      schedule: (delay, work) => {
        const timer = window.setTimeout(work, delay);
        return () => window.clearTimeout(timer);
      },
      intervalMs: 5000,
    });
    refreshRef.current = controller.refresh;
    const visibility = () => {
      if (document.hidden) controller.pause();
      else controller.resume();
    };
    const focus = () => controller.refresh();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    if (!document.hidden) controller.start();
    return () => {
      generation.current++;
      controller.dispose();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
    };
  }, [rootPath]);

  const refresh = useCallback(() => {
    if (uncertain.current) reconcileRequested.current = true;
    refreshRef.current();
  }, []);
  const run = async (action: GitWorkspaceAction): Promise<boolean> => {
    if (
      uncertain.current ||
      mutation.current ||
      awaitingRefresh.current ||
      !snapshot ||
      loadedRoot.current !== rootPath
    )
      return false;
    const owner = generation.current;
    const token = Symbol('git-action');
    mutation.current = token;
    setBusy(true);
    setError(null);
    try {
      await runGitWorkspaceAction(rootPath, { ...action, expectedRevision: snapshot.revision });
      if (owner !== generation.current || identity.current !== rootPath) return false;
      awaitingRefresh.current = true;
      refresh();
      changedRef.current();
      return true;
    } catch (reason) {
      if (owner === generation.current && identity.current === rootPath) {
        uncertain.current = hasUnknownOutcome(reason);
        setBlocked(uncertain.current);
        setError(sourceControlError(reason, action.kind));
      }
      return false;
    } finally {
      if (mutation.current === token) mutation.current = null;
      if (owner === generation.current && identity.current === rootPath && !awaitingRefresh.current) setBusy(false);
    }
  };
  return {
    snapshot,
    error,
    loading,
    blocked,
    busy: busy || (loading && !snapshot),
    refresh,
    run,
    dismissError: () => setError(null),
  };
}
