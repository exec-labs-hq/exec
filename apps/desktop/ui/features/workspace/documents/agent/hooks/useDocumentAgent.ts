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
  writeWorkspaceFile,
} from '../../../../../platform/tauri/files/content.js';
import type {
  DocumentAgent,
  DocumentAgentIO,
  DocumentAgentRun,
  DocumentAgentStart,
} from '../model/contracts.js';
import { failureCopy } from '../runtime/disk.js';
import { useDocumentAgentRecovery } from './useDocumentAgentRecovery.js';
import { useDocumentAgentRun } from './useDocumentAgentRun.js';
import { useDocumentAgentState, type DocumentAgentTarget } from './useDocumentAgentState.js';

/** A worktree removal must wait only this long before it honestly refuses. */
const SETTLE_TIMEOUT_MS = 20_000;

export function useDocumentAgent(io: DocumentAgentIO): DocumentAgent {
  const { state, runtime } = useDocumentAgentState(io);
  const recovery = useDocumentAgentRecovery(runtime);
  const run = useDocumentAgentRun(runtime, recovery);
  const start = useCallback((input: DocumentAgentStart): void => {
    if (runtime.stateRef.current.run || !input.instruction.trim()) return;
    void run(input);
  }, [run, runtime]);
  const stop = useCallback((): void => {
    const current = runtime.stateRef.current.run;
    if (!current || current.phase !== 'running') return;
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
  const revert = useCallback((tabId: string): void => {
    const undo = runtime.stateRef.current.undo;
    if (runtime.stateRef.current.run || !undo || undo.tabId !== tabId) return;
    const tab = runtime.ioRef.current.read(tabId);
    if (!tab?.metadata || tab.path !== undo.path || tab.content !== tab.savedContent) return;
    const expectedModifiedAt = tab.metadata.modifiedAt;
    const target: DocumentAgentTarget = {
      tabId,
      threadId: tab.threadId,
      path: undo.path,
      baseline: undo.content,
      agentLabel: undo.agentLabel,
    };
    runtime.targetRef.current = target;
    runtime.update((current) => ({
      ...current,
      run: {
        tabId,
        threadId: tab.threadId,
        phase: 'settling',
        agentLabel: undo.agentLabel,
        startedAt: Date.now(),
        activity: null,
        recovery: null,
      },
      notice: null,
    }));
    void (async () => {
      try {
        const metadata = await runtime.ioRef.current.queueWrite(tabId, () =>
          writeWorkspaceFile(undo.path, undo.content, expectedModifiedAt));
        runtime.ioRef.current.adopt(tabId, undo.content, metadata);
        runtime.update(() => ({
          run: null,
          notice: { tabId, message: 'Reverted to before the agent ran.' },
          undo: null,
        }));
      } catch (error) {
        runtime.update((current) => ({
          ...current,
          run: null,
          notice: {
            tabId,
            message: failureCopy(error, "Couldn't revert this document. Try again."),
          },
        }));
      } finally {
        if (runtime.targetRef.current === target) runtime.targetRef.current = null;
      }
    })();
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

  return { state, start, stop, revert, dismissNotice, settleForThreads };
}
