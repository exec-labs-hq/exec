import type {
  AcknowledgedResult,
  SessionReadyResult,
} from '../../../../../../packages/core/src/harness-host/protocol.js';
import { invokeHarness } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const unavailable = <T>(): Promise<T> =>
  Promise.reject(new Error('Coding agents are unavailable in the browser preview.'));

export const createPlanHarnessSession = (
  planId: string,
  repositoryId: string,
  harnessId: string,
  modelId?: string | null,
): Promise<SessionReadyResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('plan_harness_session_create', {
      plan_id: planId,
      repository_id: repositoryId,
      harness_id: harnessId,
      model_id: modelId ?? null,
    });

export const sendPlanHarnessText = (
  planId: string,
  sessionId: string,
  text: string,
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('plan_harness_session_send', { plan_id: planId, session_id: sessionId, text });

export const interruptPlanHarnessSession = (
  planId: string,
  sessionId: string,
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? unavailable()
    : invokeHarness('plan_harness_session_interrupt', { plan_id: planId, session_id: sessionId });

export const closePlanHarnessSession = (
  planId: string,
  sessionId: string,
): Promise<AcknowledgedResult> =>
  isBrowserPreview
    ? Promise.resolve({ op: 'acknowledged', sessionId })
    : invokeHarness('plan_harness_session_close', { plan_id: planId, session_id: sessionId });
