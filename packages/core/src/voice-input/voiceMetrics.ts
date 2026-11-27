import { createProcessMetrics } from '../metrics/index.js';
import type { MetricLabels } from '../metrics/catalog.generated.js';
import {
  VOICE_AUTH_MESSAGE, VOICE_BUSY_MESSAGE, VOICE_DEFAULT_UNAVAILABLE, VOICE_DROPPED_MESSAGE, VOICE_OFFLINE_MESSAGE, VOICE_TIMEOUT_MESSAGE,
} from '../voice/live/voiceErrorCopy.js';
import { DICTATION_MIC_UNAVAILABLE, VOICE_MIC_UNAVAILABLE } from './failureState.js';

type Reason = MetricLabels['exec_voice_failures_total']['reason'];

const metrics = createProcessMetrics('voice-input');

const REASONS: ReadonlyMap<string, Reason> = new Map([
  [VOICE_OFFLINE_MESSAGE, 'offline'],
  [VOICE_TIMEOUT_MESSAGE, 'timeout'],
  [VOICE_AUTH_MESSAGE, 'auth'],
  [VOICE_BUSY_MESSAGE, 'busy'],
  [VOICE_DROPPED_MESSAGE, 'dropped'],
  [VOICE_MIC_UNAVAILABLE, 'unavailable'],
  [DICTATION_MIC_UNAVAILABLE, 'unavailable'],
  [VOICE_DEFAULT_UNAVAILABLE, 'unavailable'],
]);

/**
 * Counts a voice failure by cause. The input is the plain sentence the person is shown, which the
 * classifier already reduced from the raw error, so no raw error text is ever read here.
 */
export function recordVoiceFailure(shownMessage: string): void {
  metrics.inc('exec_voice_failures_total', { reason: REASONS.get(shownMessage) ?? 'other' });
}

/** Sends what was counted. Called on every exit path of the host. */
export function flushVoiceMetrics(): void {
  metrics.flush();
}
