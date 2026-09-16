import { useCallback } from 'react';

import { startAgentTurn } from '../../../../conversations/transcript/agent-turn/public.js';
import { watchDocumentWrites } from '../../runtime/document-writes.js';
import type { DocumentAgentStart } from '../model/contracts.js';
import { documentTurnPrompt } from '../model/prompt.js';
import { failureCopy, readDocument } from '../runtime/disk.js';
import { documentTurnScope } from '../runtime/document-turn-scope.js';
import type { DocumentAgentRecoveryActions } from './useDocumentAgentRecovery.js';
import type {
  DocumentAgentRuntime,
  DocumentAgentTarget,
  PendingDocumentAgentStart,
} from './useDocumentAgentState.js';

/** Runs one admitted document turn from the pre-turn disk snapshot to settlement. */
export function useDocumentAgentRun(
  runtime: DocumentAgentRuntime,
  { finish, releaseIfClosed, restore, terminate }: DocumentAgentRecoveryActions,
) {
  return useCallback(async (input: DocumentAgentStart): Promise<void> => {
    const tab = runtime.ioRef.current.read(input.tabId);
    if (!tab || !input.harnessId) return;
    const target: DocumentAgentTarget = {
      tabId: tab.id,
      threadId: tab.threadId,
      // A draft acquires its path only after the required flush below.
      path: '',
      baseline: tab.content,
      agentLabel: input.agentLabel,
    };
    runtime.stoppedRef.current = false;
    runtime.targetRef.current = target;
    // Ownership is claimed before any await, including session creation.
    const pendingStart: PendingDocumentAgentStart = { cancelled: null };
    runtime.pendingStartRef.current = pendingStart;
    let admitted = false;
    let stopWatching: (() => void) | null = null;
    runtime.update(() => ({
      run: {
        tabId: target.tabId,
        threadId: target.threadId,
        phase: 'running',
        agentLabel: target.agentLabel,
        startedAt: Date.now(),
        activity: null,
        recovery: null,
      },
      notice: null,
      undo: null,
    }));
    const abandon = (message: string): void => {
      runtime.update(() => ({ run: null, notice: { tabId: target.tabId, message }, undo: null }));
    };

    try {
      try {
        // An agent reads disk, so disk must first equal the document on screen.
        await runtime.ioRef.current.flush(target.tabId);
      } catch (error) {
        abandon(failureCopy(error, "Couldn't save this document before starting. Try again."));
        return;
      }
      if (pendingStart.cancelled) {
        abandon('Stopped. The document is unchanged.');
        return;
      }
      const saved = runtime.ioRef.current.read(target.tabId);
      if (!saved?.path) {
        abandon("Couldn't save this document before starting. Try again.");
        return;
      }
      target.path = saved.path;
      const before = await readDocument(target.path);
      if (!before) {
        abandon("Couldn't read this document before starting.");
        return;
      }
      if (pendingStart.cancelled) {
        abandon('Stopped. The document is unchanged.');
        return;
      }
      target.baseline = before.content;

      const handle = await startAgentTurn(
        documentTurnScope(target.threadId),
        input.harnessId,
        input.modelId || 'default',
        documentTurnPrompt(target.path, input.instruction),
        (progress) => {
          // Late progress cannot repaint the document while it is settling.
          runtime.update((current) => current.run?.phase === 'running'
            ? { ...current, run: { ...current.run, activity: progress.label } }
            : current);
        },
      );
      runtime.handleRef.current = handle;
      stopWatching = watchDocumentWrites(target.path, before.metadata, (written) => {
        if (runtime.stateRef.current.run?.phase !== 'running') return;
        runtime.ioRef.current.adopt(target.tabId, written.content, written.metadata);
      });
      admitted = true;
      if (pendingStart.cancelled) {
        await terminate(handle, target, 'Stopped. The document is unchanged.');
        return;
      }

      const termination = await handle.settled;
      if (termination.kind === 'uncontrolled') {
        await terminate(handle, target, 'The document is back to where it was.');
        return;
      }
      if (termination.kind === 'stopped' || runtime.stoppedRef.current) return;
      if (termination.kind === 'failed') {
        await restore(target, termination.message, true);
        return;
      }

      const after = await readDocument(target.path);
      if (runtime.stoppedRef.current) return;
      if (!after) {
        await restore(target, `${target.agentLabel} couldn't finish. Try again.`, true);
        return;
      }
      if (after.content === target.baseline) {
        finish(target, `${target.agentLabel} made no changes`, null);
        return;
      }
      runtime.ioRef.current.adopt(target.tabId, after.content, after.metadata);
      finish(target, `${target.agentLabel} updated this document`, {
        tabId: target.tabId,
        path: target.path,
        content: target.baseline,
        agentLabel: target.agentLabel,
      });
    } catch (error) {
      if (!admitted) {
        abandon(runtime.stoppedRef.current
          ? 'Stopped. The document is unchanged.'
          : failureCopy(error, `${target.agentLabel} couldn't start. Try again.`));
        return;
      }
      if (runtime.stoppedRef.current) return;
      await restore(
        target,
        failureCopy(error, `${target.agentLabel} couldn't finish. Try again.`),
        true,
      );
    } finally {
      stopWatching?.();
      if (runtime.pendingStartRef.current === pendingStart) runtime.pendingStartRef.current = null;
      releaseIfClosed();
      // Keep the target for a blocked recovery retry, clear it once finished.
      if (!runtime.stateRef.current.run) runtime.targetRef.current = null;
    }
  }, [finish, releaseIfClosed, restore, runtime, terminate]);
}
