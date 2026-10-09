import {
  closeDocumentHarnessSession,
  createDocumentHarnessSession,
  sendDocumentHarnessText,
  respondDocumentHarnessRequest,
} from '../../../../../platform/tauri/harness/documents.js';
import type { TurnScope } from '../../../../conversations/transcript/agent-turn/public.js';

/**
 * A document turn is owned by the thread whose worktree holds the file. Native
 * resolves that thread to a working directory, so the renderer never names one.
 */
export function documentTurnScope(threadId: string, effort: string | null = null): TurnScope {
  return {
    create: (harnessId, modelId) => createDocumentHarnessSession(threadId, harnessId, modelId),
    send: (sessionId, text) => sendDocumentHarnessText(threadId, sessionId, text, effort),
    respond: (sessionId, requestId, response) => respondDocumentHarnessRequest(threadId, sessionId, requestId, response),
    close: (sessionId) => closeDocumentHarnessSession(threadId, sessionId),
  };
}
