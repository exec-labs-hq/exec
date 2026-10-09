import { useCallback } from 'react';

import { startAgentTurn, EMPTY_TURN_ACTIVITY, appendTurnActivity } from '../../../../conversations/transcript/agent-turn/public.js';
import { watchDocumentWrites } from '../../runtime/document-writes.js';
import type { DocumentAgentStart } from '../model/contracts.js';
import { documentTurnPrompt } from '../model/prompt.js';
import { failureCopy, readDocument } from '../runtime/disk.js';
import { documentTurnScope } from '../runtime/document-turn-scope.js';
import { withDocumentOutcome } from '../runtime/outcome.js';
import { documentChangeSummary } from '../model/change-summary.js';
import { generatedDocumentTitle } from '../model/document-title.js';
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
      documentTitle: tab.title,
      request: { ...input },
    };
    runtime.stoppedRef.current = false;
    runtime.targetRef.current = target;
    // Ownership is claimed before any await, including session creation.
    const pendingStart: PendingDocumentAgentStart = { cancelled: null };
    runtime.pendingStartRef.current = pendingStart;
    let admitted = false;
    let stopWatching: (() => void) | null = null;
    runtime.update((current) => ({
      ...current,
      run: {
        tabId: target.tabId,
        threadId: target.threadId,
        documentTitle: target.documentTitle,
        modelId: input.modelId,
        modelLabel: input.modelLabel,
        phase: 'saving',
        agentLabel: target.agentLabel,
        startedAt: Date.now(),
        activities: EMPTY_TURN_ACTIVITY,
        recovery: null,
        decisions: [],
      },
      notice: null,
    }));
    const abandon = (message: string): void => {
      runtime.update((current) => withDocumentOutcome(runtime, target,
        { ...current, run: null, notice: { tabId: target.tabId, message } },
        message, runtime.stoppedRef.current ? 'stopped' : 'failed'));
    };

    try {
      let saved;
      try {
        // An agent reads disk, so disk must first equal the document on screen.
        saved = await runtime.ioRef.current.flush(target.tabId);
      } catch (error) {
        abandon(failureCopy(error, "Couldn't save this document before starting. Try again."));
        return;
      }
      if (pendingStart.cancelled) {
        abandon('Stopped. The document is unchanged.');
        return;
      }
      if (!saved?.path) {
        abandon("Couldn't save this document before starting. Try again.");
        return;
      }
      target.path = saved.path;
      target.documentTitle = saved.title;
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
      runtime.enter('starting', null);

      const handle = await startAgentTurn(
        documentTurnScope(target.threadId, input.effort ?? null),
        input.harnessId,
        input.modelId || 'default',
        documentTurnPrompt(target.path, input.instruction),
        (progress) => {
          // Late progress cannot repaint the document while it is settling.
          runtime.update((current) => current.run && ['starting', 'running', 'waiting', 'updating'].includes(current.run.phase)
            ? { ...current, run: { ...current.run, activities: appendTurnActivity(current.run.activities, progress) } }
            : current);
        },
        (decision) => {
          runtime.update((current) => current.run && !runtime.stoppedRef.current
            && ['starting', 'running', 'waiting', 'updating'].includes(current.run.phase)
            ? { ...current, run: { ...current.run, phase: 'waiting', decisions: [
              ...current.run.decisions.filter((item) => item.nativeRequestId !== decision.nativeRequestId), decision,
            ].slice(-64) } }
            : current);
        },
      );
      runtime.handleRef.current = handle;
      if (runtime.stateRef.current.run?.phase === 'starting') runtime.enter('running', null);
      stopWatching = watchDocumentWrites(target.path, before.metadata, (written) => {
        const phase = runtime.stateRef.current.run?.phase;
        if (!phase || !['running', 'waiting', 'updating'].includes(phase)) return;
        if (phase !== 'waiting') runtime.enter('updating', null);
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

      runtime.enter('verifying', null);

      const after = await readDocument(target.path);
      if (runtime.stoppedRef.current) return;
      if (!after) {
        await restore(target, `${target.agentLabel} couldn't finish. Try again.`, true);
        return;
      }
      runtime.ioRef.current.adopt(target.tabId, after.content, after.metadata);
      if (after.content === target.baseline) {
        finish(target, 'The document is unchanged.', 'unchanged');
        return;
      }
      // Naming is best effort: a taken name or failed rename keeps the document as it is.
      const title = generatedDocumentTitle(tab.title, after.content);
      if (title) await runtime.ioRef.current.rename?.(target.tabId, title).catch(() => undefined);
      if (runtime.stoppedRef.current) return;
      finish(target, documentChangeSummary(target.baseline, after.content), 'completed');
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
