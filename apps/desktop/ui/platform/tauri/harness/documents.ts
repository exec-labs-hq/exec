import type {
  AcknowledgedResult,
  SessionReadyResult,
} from '../../../../../../packages/core/src/harness-host/protocol.js';
import { invokeHarness } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const unavailable = <T>(): Promise<T> =>
  Promise.reject(new Error('Coding agents are unavailable in the browser preview.'));

export const createDocumentHarnessSession = (
  threadId: string,
  harnessId: string,
  modelId?: string | null,
): Promise<SessionReadyResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('document_harness_session_create', {
      thread_id: threadId,
      harness_id: harnessId,
      model_id: modelId ?? null,
    });

export const sendDocumentHarnessText = (
  threadId: string,
  sessionId: string,
  text: string,
  effort: string | null = null,
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('document_harness_session_send', { thread_id: threadId, session_id: sessionId, text, effort });

export const respondDocumentHarnessRequest = (
  threadId: string,
  sessionId: string,
  requestId: string,
  response: Record<string, unknown>,
): Promise<AcknowledgedResult> =>
  isBrowserPreview ? unavailable()
    : invokeHarness('document_harness_session_respond', {
      thread_id: threadId, session_id: sessionId, native_request_id: requestId, response,
    });

export const closeDocumentHarnessSession = (
  threadId: string,
  sessionId: string,
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'acknowledged', sessionId })
    : invokeHarness('document_harness_session_close', { thread_id: threadId, session_id: sessionId });
