/**
 * Which conversation a send is aimed at.
 *
 * This used to be inferred inside the composer's caller by comparing the open
 * chat's harness and model against whatever the composer happened to hold. That
 * inference lost sends: a saved conversation stores a null model, the composer's
 * asynchronous model catalog resolves a concrete default into its own state, the
 * two stop being equal, and the send silently opened a different conversation
 * instead of continuing the one the person was reading.
 *
 * The destination is therefore carried, not reconstructed. The only inputs that
 * may fork a conversation are things a person actually did: choosing a different
 * agent, or choosing a different model.
 */

/** The conversation the person is looking at, as the workspace knows it. */
export interface OpenChatBinding {
  /** Null until the chat has been bound to a durable conversation. */
  readonly conversationId: string | null;
  readonly harnessId: string | null;
  /** The model frozen into the binding. Null means the harness native default. */
  readonly selectedModelId: string | null;
}

export interface SessionTargetRequest {
  /**
   * The saved conversation this send is aimed at, or null for a new one.
   *
   * Supplied by the surface that owns the destination, never derived here.
   */
  readonly conversationId: string | null;
  readonly harnessId: string;
  /**
   * The model to use. Null means "whatever the binding already has", which is
   * also how a harness native default is expressed.
   *
   * A model a catalog resolved on its own must arrive here as null. A default
   * nobody chose is not a choice, and must not be able to fork a conversation.
   */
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
 * Order matters and each step is a rule:
 *
 * 1. A request naming a conversation that is not the open one is a defect in the
 *    caller, not a reason to start a conversation somewhere else. It throws.
 * 2. The named conversation resumes when the agent matches and no model change
 *    was asked for. A stored null model resumes exactly like a stored model.
 * 3. A different agent, or a model different from the one the binding froze,
 *    creates a new conversation. A bound conversation is immutable, so changing
 *    either is a new conversation by definition, not a rebind.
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
