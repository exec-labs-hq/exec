import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

export type OnboardingDictationGesture = 'down' | 'up' | 'abort' | 'cancel' | 'leave';
export type OnboardingVoiceGesture = 'ptt_down' | 'ptt_up' | 'handsfree_lock' | 'screen_context' | 'end' | 'leave';

export type OnboardingRefusalReason =
  | 'signed_out'
  | 'not_onboarding'
  | 'disabled'
  | 'microphone_permission'
  | 'unavailable';

export interface OnboardingGestureResult {
  accepted: boolean;
  reason?: OnboardingRefusalReason;
  screenContextShared?: boolean;
}

const PREVIEW_IDLE: OnboardingGestureResult = { accepted: false, reason: 'unavailable' };
const PREVIEW_OK: OnboardingGestureResult = { accepted: true };

export function onboardingDictationGesture(
  gesture: OnboardingDictationGesture,
): Promise<OnboardingGestureResult> {
  if (isBrowserPreview) {
    return Promise.resolve(gesture === 'down' ? PREVIEW_IDLE : PREVIEW_OK);
  }
  return invokeFinite<OnboardingGestureResult>('onboarding_dictation_gesture', { gesture });
}

export function onboardingVoiceGesture(
  gesture: OnboardingVoiceGesture,
  screenImage?: string,
): Promise<OnboardingGestureResult> {
  if (isBrowserPreview) {
    return Promise.resolve(
      gesture === 'ptt_down' || gesture === 'handsfree_lock' || gesture === 'screen_context' ? PREVIEW_IDLE : PREVIEW_OK,
    );
  }
  return invokeFinite<OnboardingGestureResult>('onboarding_voice_gesture', { gesture, ...(screenImage === undefined ? {} : { screen_image: screenImage }) });
}
