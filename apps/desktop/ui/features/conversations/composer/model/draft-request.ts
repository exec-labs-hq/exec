/** A one-shot request to prefill the draft of the scoped prompt target `targetTabId`. */
export interface ComposerDraftRequest {
  id: number;
  targetTabId: string;
  text: string;
}

/** The outcome of one request: filled an empty draft, kept a non-empty one, or named another target. */
export interface ComposerDraftAck {
  id: number;
  status: 'applied' | 'kept' | 'stale';
}

/** Match the dock's task-first surface selection before considering pinned targets. */
export function resolveComposerDraftContext(input: {
  taskConversationId: string | null;
  hasActiveThread: boolean;
  documentTabId: string | null;
  canvasTabId: string | null;
  ownerTabId: string | null;
}): string {
  if (input.taskConversationId) return input.taskConversationId;
  if (!input.hasActiveThread) return 'workspace';
  return input.documentTabId ?? input.canvasTabId ?? input.ownerTabId ?? 'workspace';
}
