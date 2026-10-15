/**
 * Asking an agent to write the Markdown document a person is looking at.
 *
 * One turn owns one document at a time. The visible document is flushed before
 * the turn, locked while it runs, and then either adopts the completed disk
 * bytes or restores the baseline only after the session is proven closed.
 */
import { useCallback, useEffect } from 'react';

import {
  restoreMarkdownWorkspaceFile,
} from '../../../../../platform/tauri/files/content.js';
import type {
  DocumentAgent,
  DocumentAgentIO,
  DocumentAgentRun,
  DocumentAgentStart,
} from '../model/contracts.js';
import { canStopDocumentRun } from '../model/contracts.js';
import { useDocumentAgentRecovery } from './useDocumentAgentRecovery.js';
import { useDocumentAgentRun } from './useDocumentAgentRun.js';
import { useDocumentAgentState } from './useDocumentAgentState.js';

/** A worktree removal must wait only this long before it honestly refuses. */
const SETTLE_TIMEOUT_MS = 20_000;

export function useDocumentAgent(io: DocumentAgentIO): DocumentAgent {
  const { state, runtime } = useDocumentAgentState(io);
  const recovery = useDocumentAgentRecovery(runtime);
  const run = useDocumentAgentRun(runtime, recovery);
  const start = useCallback((input: DocumentAgentStart): boolean => {
    if (runtime.stateRef.current.run || !input.instruction.trim() || !input.harnessId
      || !runtime.ioRef.current.read(input.tabId)) return false;
    void run(input);
    return true;
  }, [run, runtime]);
  const stop = useCallback((): void => {
    const current = runtime.stateRef.current.run;
    if (!current) return;
    // A close click retries the held recovery; the tab still owns any live writer.
    if (current.phase === 'blocked') { current.recovery?.onRetry(); return; }
    if (!canStopDocumentRun(current.phase)) return;
    runtime.stoppedRef.current = true;
    const handle = runtime.handleRef.current;
    if (!handle) {
      // A pending session will be terminated by the run once it arrives.
      if (runtime.pendingStartRef.current) runtime.pendingStartRef.current.cancelled = 'stopped';
      return;
    }
    const target = runtime.targetRef.current;
    if (!target) return;
    void recovery.terminate(handle, target, 'Stopped. The document is unchanged.');
  }, [recovery.terminate, runtime]);
  const respond = useCallback(async (requestId: string, response: Record<string, unknown>): Promise<void> => {
    const handle = runtime.handleRef.current;
    const target = runtime.targetRef.current;
    const current = runtime.stateRef.current.run;
    if (!handle || !target || current?.phase !== 'waiting'
      || !current.decisions.some((item) => item.nativeRequestId === requestId)) {
      throw new Error('This request is no longer available.');
    }
    await handle.respond(requestId, response);
    if (runtime.targetRef.current !== target || runtime.stoppedRef.current) return;
    runtime.update((state) => {
      if (!state.run || state.run.phase !== 'waiting') return state;
      const decisions = state.run.decisions.filter((item) => item.nativeRequestId !== requestId);
      return { ...state, run: { ...state.run, decisions, phase: decisions.length ? 'waiting' : 'running' } };
    });
  }, [runtime]);
  const reclaim = useCallback((tabId: string): DocumentAgentStart | null => {
    const result = runtime.stateRef.current.results[tabId];
    if (!result || runtime.stateRef.current.run) return null;
    runtime.update((current) => ({
      ...current,
      results: Object.fromEntries(Object.entries(current.results).filter(([id]) => id !== tabId)),
      notice: current.notice?.tabId === tabId ? null : current.notice,
    }));
    return result.request;
  }, [runtime]);
  const dismissNotice = useCallback((): void => {
    runtime.update((current) => current.notice ? { ...current, notice: null } : current);
  }, [runtime]);
  const settleForThreads = useCallback(async (threadIds: ReadonlySet<string>): Promise<boolean> => {
    const affected = (): DocumentAgentRun | null => {
      const active = runtime.stateRef.current.run;
      return active && threadIds.has(active.threadId) ? active : null;
    };
    const current = affected();
    if (!current) return true;
    if (current.phase === 'blocked') return false;
    stop();
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    while (affected() && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    return affected() === null;
  }, [runtime, stop]);

  // On unmount, close first. A best-effort restore never races a live session.
  useEffect(() => () => {
    if (runtime.pendingStartRef.current) runtime.pendingStartRef.current.cancelled = 'stopped';
    const handle = runtime.handleRef.current;
    const target = runtime.targetRef.current;
    runtime.handleRef.current = null;
    if (!handle) return;
    void (async () => {
      try {
        await handle.stop();
      } catch {
        handle.release();
        return;
      }
      if (!target) return;
      await restoreMarkdownWorkspaceFile(target.threadId, target.path, target.baseline)
        .catch(() => undefined);
    })();
  }, []);

  return { state, start, stop, respond, reclaim, dismissNotice, settleForThreads };
}
