/** Which conversation a send is aimed at. */
export interface OpenChatBinding {
  /** Null until the chat has been bound to a durable conversation. */
  readonly conversationId: string | null;
  readonly harnessId: string | null;
  /** The model frozen into the binding. Null means the harness native default. */
  readonly selectedModelId: string | null;
}

export interface SessionTargetRequest {
  /** The durable conversation the send is aimed at, or null for a new one. */
  readonly conversationId: string | null;
  readonly harnessId: string;
  /** Null retains the existing binding or native harness default. */
  readonly modelId: string | null;
}

export type SessionTarget =
  | { readonly kind: 'resume'; readonly conversationId: string }
  | { readonly kind: 'create'; readonly harnessId: string; readonly modelId: string | null };

export class SessionTargetMismatchError extends Error {
  constructor(readonly requested: string, readonly open: string | null) {
    super(
      `The conversation this message was aimed at is no longer open (${requested}).`,
    );
    this.name = 'SessionTargetMismatchError';
  }
}

/**
 * Resolve one send to exactly one conversation.
 *
 * A named but no-longer-open conversation fails rather than silently starting
 * elsewhere. A deliberate harness or model change makes a fresh immutable
 * conversation, while a native default nobody selected remains a resume.
 */
export function resolveSessionTarget(
  request: SessionTargetRequest,
  openChat: OpenChatBinding,
): SessionTarget {
  const create: SessionTarget = {
    kind: 'create',
    harnessId: request.harnessId,
    modelId: request.modelId,
  };

  if (request.conversationId === null) return create;

  if (request.conversationId !== openChat.conversationId) {
    throw new SessionTargetMismatchError(request.conversationId, openChat.conversationId);
  }

  if (openChat.harnessId !== request.harnessId) return create;
  if (request.modelId !== null && request.modelId !== openChat.selectedModelId) return create;

  return { kind: 'resume', conversationId: request.conversationId };
}
