export interface SendAttemptTarget {
  readonly layout: 'home' | 'docked';
  readonly fenceKey: string | null;
  readonly documentTabId: string | null;
  readonly terminalTabId: string | null;
  readonly canvasTabId: string | null;
  readonly draftContextId: string | null;
  readonly conversationId: string | null;
  admittedConversationId: string | null;
}

export const UNSCOPED_ATTEMPT_TARGET: SendAttemptTarget = {
  layout: 'docked',
  fenceKey: null,
  documentTabId: null,
  terminalTabId: null,
  canvasTabId: null,
  draftContextId: null,
  conversationId: null,
  admittedConversationId: null,
};

export function buildAttemptTarget(input: {
  layout: 'home' | 'docked';
  fenceKey?: string | null;
  documentTabId?: string | null;
  terminalTabId?: string | null;
  canvasTabId?: string | null;
  draftContextId?: string | null;
  conversationId?: string | null;
}): SendAttemptTarget {
  return {
    layout: input.layout,
    fenceKey: input.fenceKey ?? null,
    documentTabId: input.documentTabId ?? null,
    terminalTabId: input.terminalTabId ?? null,
    canvasTabId: input.canvasTabId ?? null,
    draftContextId: input.draftContextId ?? null,
    conversationId: input.conversationId ?? null,
    admittedConversationId: null,
  };
}

/**
 * True when `current` still points at the conversation or tab that initiated `attempt`.
 * Admits in-place session creation and confirmed new-chat switches (`admittedConversationId`).
 */
export function matchesAttemptTarget(
  current: SendAttemptTarget,
  attempt: SendAttemptTarget,
): boolean {
  if (attempt.layout === 'home') return current.layout === 'home';
  if (current.layout !== attempt.layout) return false;
  if (current.fenceKey !== attempt.fenceKey) return false;
  if (current.documentTabId !== attempt.documentTabId) return false;
  if (current.terminalTabId !== attempt.terminalTabId) return false;
  if (
    attempt.canvasTabId !== null &&
    current.canvasTabId !== null &&
    current.canvasTabId !== attempt.canvasTabId
  ) {
    return false;
  }
  if (attempt.admittedConversationId !== null && current.conversationId === attempt.admittedConversationId) {
    return true;
  }
  if (current.conversationId !== attempt.conversationId) return false;
  return current.draftContextId === attempt.draftContextId;
}
