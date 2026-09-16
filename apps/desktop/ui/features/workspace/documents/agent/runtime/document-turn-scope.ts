import {
  closeDocumentHarnessSession,
  createDocumentHarnessSession,
  sendDocumentHarnessText,
} from '../../../../../platform/tauri/harness/documents.js';
import type { TurnScope } from '../../../../conversations/transcript/agent-turn/public.js';

/**
 * A document turn is owned by the thread whose worktree holds the file. Native
 * resolves that thread to a working directory, so the renderer never names one.
 */
export function documentTurnScope(threadId: string): TurnScope {
  return {
    create: (harnessId, modelId) => createDocumentHarnessSession(threadId, harnessId, modelId),
    send: (sessionId, text) => sendDocumentHarnessText(threadId, sessionId, text),
    close: (sessionId) => closeDocumentHarnessSession(threadId, sessionId),
  };
}
