import type { DocumentAgentOutcome, DocumentAgentState } from '../model/contracts.js';
import type { DocumentAgentRuntime, DocumentAgentTarget } from '../hooks/useDocumentAgentState.js';
import { EMPTY_TURN_ACTIVITY, settleTurnActivity } from '../../../../conversations/transcript/agent-turn/public.js';

/** Retain a bounded, document-owned result without retaining closed documents. */
export function withDocumentOutcome(
  runtime: DocumentAgentRuntime,
  target: DocumentAgentTarget,
  current: DocumentAgentState,
  message: string,
  status: DocumentAgentOutcome,
): DocumentAgentState {
  const retained = Object.entries(current.results)
    .filter(([id]) => id !== target.tabId && runtime.ioRef.current.read(id))
    .slice(-63);
  return { ...current, results: {
    ...Object.fromEntries(retained),
    [target.tabId]: {
      tabId: target.tabId, threadId: target.threadId, documentTitle: target.documentTitle,
      status, message, completedAt: Date.now(), request: target.request,
      activities: settleTurnActivity(runtime.stateRef.current.run?.activities
        ?? current.results[target.tabId]?.activities ?? EMPTY_TURN_ACTIVITY, status === 'stopped'),
    },
  } };
}
