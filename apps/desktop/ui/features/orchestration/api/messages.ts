import { invokeFinite } from '../../../platform/tauri/client.js';
import type { ChildrenPage, PageCursor } from '../model/digest.js';
import { decodeMessagesPage, type MessageKind, type MessagesPage } from '../model/message.js';

export interface MessagesQuery {
  runId: string;
  /** Only messages sent to or from this agent. */
  workerId?: string | null;
  questionsOnly?: boolean;
  /** The last sequence already read. */
  afterSeq?: number;
  limit?: number;
}

/** A bounded page of a Run's messages after `afterSeq`, oldest first. */
export const orchestrationMessagesList = async (query: MessagesQuery): Promise<MessagesPage> =>
  decodeMessagesPage(
    await invokeFinite<unknown>('orchestration_messages_list', {
      run_id: query.runId,
      ...(query.workerId ? { worker_id: query.workerId } : {}),
      questions_only: query.questionsOnly === true,
      after_seq: query.afterSeq ?? 0,
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    }),
  );

export interface PersonMessage {
  runId: string;
  /** The recipient's agent path. */
  to: string;
  kind: Extract<MessageKind, 'directive' | 'answer' | 'hint'>;
  text: string;
  /** The question being answered. */
  reMessageId?: string;
  interrupt?: boolean;
  /** Makes a repeat of this send return the first one. */
  idempotencyKey: string;
}

/** Send as the person. The daemon stamps it as a directive from `You`. */
export const orchestrationSendMessage = (
  message: PersonMessage,
): Promise<{ messageId: string; runSeq: number; replayed: boolean }> =>
  invokeFinite('orchestration_send', {
    run_id: message.runId,
    to: message.to,
    kind: message.kind,
    text: message.text,
    ...(message.reMessageId ? { re_message_id: message.reMessageId } : {}),
    interrupt: message.interrupt === true,
    idempotency_key: message.idempotencyKey,
  });

/** One page of an agent's children, or its digest rows when it has many. */
export const orchestrationChildrenPage = (args: {
  runId: string;
  path?: string;
  state?: string;
  page?: PageCursor;
  limit?: number;
}): Promise<ChildrenPage> =>
  invokeFinite('orchestration_children_page', {
    run_id: args.runId,
    ...(args.path ? { path: args.path } : {}),
    ...(args.state ? { state: args.state } : {}),
    ...(args.page ? { page: args.page } : {}),
    ...(args.limit === undefined ? {} : { limit: args.limit }),
  });

/** Allow a Run another batch of items after it reached its budget. */
export const orchestrationRaiseRunBudget = (
  runId: string,
  requested = 100,
): Promise<{ runId: string; itemBudget: number }> =>
  invokeFinite('orchestration_raise_run_budget', { run_id: runId, requested });
