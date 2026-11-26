import type { PromptAttachment } from '../attachments/public.js';
/** A one-shot request to prefill the draft of the scoped prompt target `targetTabId`. */
export interface ComposerDraftRequest {
  id: number;
  targetTabId: string;
  text: string;
  attachments?: readonly PromptAttachment[];
  /** Selecting a welcome suggestion replaces the draft; other prefills preserve existing text. */
  replace?: boolean;
  /** Prepends/merges the brief idempotently while keeping any existing user draft text and attachments. */
  preserveDraft?: boolean;
}

/** The outcome of one request: applied text, preserved the draft, or named another target. */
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
