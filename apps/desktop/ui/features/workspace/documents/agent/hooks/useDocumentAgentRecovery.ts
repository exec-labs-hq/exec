import { useCallback } from 'react';

import { restoreMarkdownWorkspaceFile } from '../../../../../platform/tauri/files/content.js';
import type { AgentTurnHandle } from '../../../../conversations/transcript/agent-turn/public.js';
import type {
  DocumentAgentRecovery,
  DocumentAgentOutcome,
} from '../model/contracts.js';
import { readDocument } from '../runtime/disk.js';
import { withDocumentOutcome } from '../runtime/outcome.js';
import type { DocumentAgentRuntime, DocumentAgentTarget } from './useDocumentAgentState.js';

export interface DocumentAgentRecoveryActions {
  releaseIfClosed: () => void;
  finish: (target: DocumentAgentTarget, message: string, status?: DocumentAgentOutcome) => void;
  restore: (target: DocumentAgentTarget, message: string, agentStopped: boolean, status?: DocumentAgentOutcome) => Promise<void>;
  terminate: (handle: AgentTurnHandle, target: DocumentAgentTarget, message: string) => Promise<void>;
}

/** Owns close-before-restore recovery, including the held recovery callbacks. */
export function useDocumentAgentRecovery(runtime: DocumentAgentRuntime): DocumentAgentRecoveryActions {
  const releaseIfClosed = useCallback((): void => {
    if (runtime.handleRef.current && !runtime.handleRef.current.isClosed()) return;
    runtime.handleRef.current = null;
  }, [runtime]);
  const finish = useCallback(
    (target: DocumentAgentTarget, message: string, status: DocumentAgentOutcome = 'failed'): void => {
      releaseIfClosed();
      runtime.update((current) => withDocumentOutcome(runtime, target, {
        ...current,
        run: null,
        notice: { tabId: target.tabId, message },
      }, message, status));
    },
    [releaseIfClosed, runtime],
  );
  const restore = useCallback(
    async (target: DocumentAgentTarget, message: string, agentStopped: boolean, status: DocumentAgentOutcome = 'failed'): Promise<void> => {
      runtime.enter('settling', null);
      const current = await readDocument(target.path);
      if (current && current.content === target.baseline) {
        runtime.ioRef.current.adopt(target.tabId, target.baseline, current.metadata);
        finish(target, message, status);
        return;
      }
      try {
        const metadata = await runtime.ioRef.current.queueWrite(target.tabId, () =>
          restoreMarkdownWorkspaceFile(target.threadId, target.path, target.baseline));
        runtime.ioRef.current.adopt(target.tabId, target.baseline, metadata);
        finish(target, message, status);
      } catch {
        const keepAgentText = async (): Promise<void> => {
          const disk = await readDocument(target.path);
          if (!disk) {
            runtime.enter('blocked', {
              ...held,
              message: `What ${target.agentLabel} left cannot be opened as a document.`,
              onKeepAgentText: null,
            });
            return;
          }
          runtime.ioRef.current.adopt(target.tabId, disk.content, disk.metadata);
          finish(target, `Kept what ${target.agentLabel} wrote.`, 'completed');
        };
        const held: DocumentAgentRecovery = {
          kind: 'restore-failed',
          message: `${target.agentLabel} changed this document and it couldn't be put back.`,
          retryLabel: 'Restore the document',
          onRetry: () => void restore(target, 'The document is back to where it was.', agentStopped, status),
          onKeepAgentText: agentStopped ? () => void keepAgentText() : null,
        };
        runtime.enter('blocked', held);
      }
    },
    [finish, runtime],
  );
  const terminate = useCallback(
    async (handle: AgentTurnHandle, target: DocumentAgentTarget, message: string): Promise<void> => {
      runtime.enter('settling', null);
      try {
        await handle.stop();
      } catch {
        runtime.enter('blocked', {
          kind: 'stop-failed',
          message: `${target.agentLabel} couldn't be stopped, so this document stays locked until it is.`,
          retryLabel: 'Try stopping again',
          onRetry: () => void terminate(handle, target, message),
          onKeepAgentText: null,
        });
        return;
      }
      releaseIfClosed();
      await restore(target, message, true, runtime.stoppedRef.current ? 'stopped' : 'failed');
    },
    [releaseIfClosed, restore, runtime],
  );

  return { releaseIfClosed, finish, restore, terminate };
}
