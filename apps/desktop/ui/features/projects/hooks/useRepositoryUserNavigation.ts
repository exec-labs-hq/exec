import { useCallback, useEffect, useRef } from 'react';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { recordRepositoryUserNavigation } from '../../../platform/tauri/projects/navigation.js';
import { errorMessage } from '../../../platform/tauri/operations.js';

/** Provides explicit user actions with a writer; hydration has no write effect. */
export function useRepositoryUserNavigation(threads: readonly Thread[], onError: (message: string) => void, lifetimeKey = '') {
  const writes = useRef(Promise.resolve());
  const pending = useRef(0);
  const intent = useRef(0);
  const scope = useRef({ key: lifetimeKey });
  const mounted = useRef(true);
  if (scope.current.key !== lifetimeKey) scope.current = { key: lifetimeKey };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const cancelExplicitThreadActions = useCallback(() => { intent.current += 1; }, []);
  const recordThreadUse = useCallback(async (threadId: string, isCurrent: () => boolean = () => true) => {
    const thread = threads.find(item => item.id === threadId);
    if (!thread?.repositoryId) return;
    if (pending.current >= 32) throw new Error('Finish opening a workspace before choosing another.');
    const captured = scope.current;
    pending.current += 1;
    const next = writes.current.then(() => {
      if (!mounted.current || scope.current !== captured || !isCurrent()) throw new Error('This workspace is no longer open.');
      return recordRepositoryUserNavigation(thread.repositoryId, thread.id);
    }).then(() => undefined);
    writes.current = next.catch(() => undefined);
    try {
      await next;
      if (!mounted.current || scope.current !== captured || !isCurrent()) throw new Error('This workspace is no longer open.');
    } finally { pending.current -= 1; }
  }, [threads]);
  /** Capture before asynchronous preparation so a newer destination wins. */
  const captureExplicitThreadAction = useCallback(() => {
    const ticket = ++intent.current;
    const captured = scope.current;
    const current = () => mounted.current && intent.current === ticket && scope.current === captured;
    return { current, recordThreadUse: (threadId: string) => recordThreadUse(threadId, current) };
  }, [recordThreadUse]);
  const runExplicitThreadAction = useCallback(async (threadId: string, action: () => void, confirm?: () => Promise<boolean>) => {
    const ticket = ++intent.current;
    const captured = scope.current;
    const current = () => mounted.current && intent.current === ticket && scope.current === captured;
    try {
      if (confirm && (!(await confirm()) || !current())) return;
      await recordThreadUse(threadId);
      if (current()) action();
    } catch (reason) { if (current()) onError(errorMessage(reason)); }
  }, [onError, recordThreadUse]);
  return { recordThreadUse, runExplicitThreadAction, captureExplicitThreadAction, cancelExplicitThreadActions };
}
