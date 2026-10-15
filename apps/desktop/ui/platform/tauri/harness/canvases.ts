import type {
  AcknowledgedResult, SessionReadyResult,
} from '../../../../../../packages/core/src/harness-host/protocol.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

export interface CanvasSessionStart { ready: SessionReadyResult; runId: string }

/** Preserve a malformed reply's known owner so the lifecycle can close it. */
export class CanvasSessionShapeError extends Error {
  constructor(readonly sessionId: string | null) {
    super('Canvas agent could not start. Try again.');
    this.name = 'CanvasSessionShapeError';
  }
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
const identity = (value: unknown): value is string => typeof value === 'string'
  && value.trim().length > 0 && new TextEncoder().encode(value).byteLength <= 512;
const unavailable = <T>(): Promise<T> =>
  Promise.reject(new Error('Coding agents are unavailable in the browser preview.'));

export async function createCanvasHarnessSession(
  threadId: string, projectId: string, harnessId: string, modelId?: string | null,
): Promise<CanvasSessionStart> {
  if (isBrowserPreview) return unavailable();
  const value = record(await invokeFinite<unknown>('canvas_harness_session_create', {
    thread_id: threadId, project_id: projectId, harness_id: harnessId, model_id: modelId ?? null,
  }));
  const ready = record(value?.ready);
  const binding = record(ready?.binding);
  const sessionId = identity(binding?.sessionId) ? binding.sessionId : null;
  if (!sessionId || !identity(value?.runId) || ready?.op !== 'session.ready') {
    throw new CanvasSessionShapeError(sessionId);
  }
  return { ready: ready as unknown as SessionReadyResult, runId: value.runId };
}

export const sendCanvasHarnessText = (
  threadId: string, projectId: string, sessionId: string, text: string,
  effort: string | null = null,
): Promise<AcknowledgedResult> => isBrowserPreview ? unavailable()
  : invokeFinite('canvas_harness_session_send', {
    thread_id: threadId, project_id: projectId, session_id: sessionId, text, effort,
  });

export const respondCanvasHarnessRequest = (
  threadId: string, projectId: string, sessionId: string, requestId: string,
  response: Record<string, unknown>,
): Promise<AcknowledgedResult> => isBrowserPreview ? unavailable()
  : invokeFinite('canvas_harness_session_respond', {
    thread_id: threadId, project_id: projectId, session_id: sessionId,
    native_request_id: requestId, response,
  });

export const closeCanvasHarnessSession = (
  threadId: string, projectId: string, sessionId: string,
): Promise<AcknowledgedResult> => isBrowserPreview
  ? Promise.resolve({ op: 'acknowledged', sessionId })
  : invokeFinite('canvas_harness_session_close', {
    thread_id: threadId, project_id: projectId, session_id: sessionId,
  });
