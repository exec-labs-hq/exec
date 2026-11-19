import type {
  AcknowledgedResult,
  SessionReadyResult,
} from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { PastedTextAttachmentInput } from '../../../entities/harness/model/lifecycle.js';
import { invokeHarness } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const unavailable = <T>(): Promise<T> =>
  Promise.reject(new Error('Coding agents are unavailable in the browser preview.'));

export const createHarnessSession = (
  threadId: string,
  harnessId: string,
  modelId?: string | null,
  planningIntent?: string,
  options?: { purpose?: 'personal'; requestId?: string },
): Promise<SessionReadyResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('harness_session_create', {
      thread_id: threadId,
      harness_id: harnessId,
      model_id: modelId ?? null,
      ...(planningIntent === undefined ? {} : { planning_intent: planningIntent }),
      ...(options?.purpose === undefined ? {} : { purpose: options.purpose }),
      ...(options?.requestId === undefined ? {} : { request_id: options.requestId }),
    });

export const resumeHarnessSession = (conversationId: string): Promise<SessionReadyResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('harness_session_resume', { conversation_id: conversationId });

export const sendHarnessText = (
  conversationId: string,
  text: string,
  pastedTextAttachments: readonly PastedTextAttachmentInput[] = [],
  displayText?: string,
  continuationTicket?: string,
  effort?: string | null,
  options?: { requestId: string; expectedHarnessId?: string; expectedModelId?: string | null; expectedBindingGeneration?: number },
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('harness_session_send', {
      conversation_id: conversationId,
      text,
      pasted_text_attachments: pastedTextAttachments,
      display_text: displayText,
      continuation_ticket: continuationTicket,
      effort: effort ?? null,
      ...(options?.requestId === undefined ? {} : { request_id: options.requestId }),
      ...(options?.expectedHarnessId === undefined ? {} : {
        expected_harness_id: options.expectedHarnessId, expected_model_id: options.expectedModelId ?? null,
        ...(options.expectedBindingGeneration === undefined ? {} : { expected_binding_generation: options.expectedBindingGeneration }),
      }),
    });

export const interruptHarnessSession = (conversationId: string): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('harness_session_interrupt', { conversation_id: conversationId });

/** What became of an idea offered to running work. `reason` says why it was not delivered. */
export interface SteerResult {
  delivered: boolean;
  reason?: 'no_active_turn' | 'unsupported';
}

/** Add an idea to the turn a conversation is running, without interrupting it. Only some agents can take it. */
export const steerHarnessSession = (conversationId: string, text: string): Promise<SteerResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('harness_session_steer', { conversation_id: conversationId, text });

export const closeHarnessSession = (conversationId: string): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'acknowledged' })
    : invokeHarness('harness_session_close', { conversation_id: conversationId });

export const invokeHarnessCommand = (
  conversationId: string,
  commandId: string,
  commandSlash: string,
  argumentText?: string | null,
  expected?: { expectedHarnessId: string; expectedModelId: string | null; expectedBindingGeneration: number },
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('harness_session_invoke_command', {
      conversation_id: conversationId,
      command_id: commandId,
      command_slash: commandSlash,
      argument_text: argumentText ?? null,
      ...(expected ? { expected_harness_id: expected.expectedHarnessId, expected_model_id: expected.expectedModelId,
        expected_binding_generation: expected.expectedBindingGeneration } : {}),
    });

export const respondToHarnessRequest = (
  conversationId: string,
  nativeRequestId: string,
  response: Record<string, unknown>,
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('harness_session_respond', {
      conversation_id: conversationId,
      native_request_id: nativeRequestId,
      response,
    });
