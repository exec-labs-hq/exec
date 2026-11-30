import { useEffect, type MutableRefObject } from 'react';

import type { SessionState } from '../../../platform/tauri/event-contract.js';
import {
  onboardingVoiceGesture,
  type OnboardingRefusalReason,
} from '../../../platform/tauri/onboarding-voice.js';
import type { PracticeKey } from '../model/voice-keys.js';
import type { ScreenVoiceContext } from './useScreenVoiceContext.js';

export interface OnboardingVoiceKeyOptions {
  step: 'voice' | 'hands_free' | 'screen_practice' | null;
  available: boolean;
  targets: readonly PracticeKey[];
  isLive: (state: SessionState) => boolean;
  stateRef: MutableRefObject<SessionState>;
  holdingRef: MutableRefObject<boolean>;
  lockedRef: MutableRefObject<boolean>;
  activeTurnRef: MutableRefObject<boolean>;
  contextRef: MutableRefObject<(() => ScreenVoiceContext | undefined) | undefined>;
  commitDraft: () => void;
  endCall: () => void;
  onTurnStart: () => void;
  setPttShared: (shared: boolean) => void;
  setRefusal: (reason: OnboardingRefusalReason | null) => void;
  setHandsFreeLocked: (locked: boolean) => void;
}

/** DOM keyboard and window-blur gestures for onboarding push-to-talk, hands-free, and screen practice. */
export function useOnboardingVoiceKeys({
  step,
  available,
  targets,
  isLive,
  stateRef,
  holdingRef,
  lockedRef,
  activeTurnRef,
  contextRef,
  commitDraft,
  endCall,
  onTurnStart,
  setPttShared,
  setRefusal,
  setHandsFreeLocked,
}: OnboardingVoiceKeyOptions): void {
  const talkCode = targets[0]?.code ?? null;
  const commandCode = step === 'voice' ? null : targets[1]?.code ?? null;

  useEffect(() => {
    if (step === null || !available || talkCode === null) return undefined;
    let mounted = true;
    const down = new Set<string>();

    const release = (withContext: boolean): void => {
      holdingRef.current = false;
      commitDraft();
      const context = withContext ? contextRef.current?.() : undefined;
      const request = context ? onboardingVoiceGesture('ptt_up', context.image) : onboardingVoiceGesture('ptt_up');
      void request
        .then((result) => {
          if (!mounted || !context) return;
          if (result.screenContextShared) {
            context.sent();
            setPttShared(true);
          } else if (!result.accepted) {
            setRefusal(result.reason ?? 'unavailable');
          }
        })
        .catch(() => {
          if (mounted && context) setRefusal('unavailable');
        });
    };

    const fail = (reason: OnboardingRefusalReason, resetLock: boolean): void => {
      if (!mounted) return;
      if (resetLock) {
        lockedRef.current = false;
        setHandsFreeLocked(false);
      } else {
        holdingRef.current = false;
      }
      setRefusal(reason);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        down.clear();
        if (lockedRef.current || holdingRef.current || isLive(stateRef.current)) endCall();
        return;
      }
      if (event.code !== talkCode && event.code !== commandCode) return;
      if (event.repeat || down.has(event.code)) return;
      down.add(event.code);

      if (commandCode !== null && down.has(talkCode) && down.has(commandCode)) {
        if (lockedRef.current) return;
        const fromHold = holdingRef.current;
        const failLock = (reason: OnboardingRefusalReason): void => {
          if (!mounted || !lockedRef.current) return;
          if (fromHold) endCall();
          fail(reason, true);
        };
        activeTurnRef.current = true;
        lockedRef.current = true;
        holdingRef.current = false;
        onTurnStart();
        void onboardingVoiceGesture('handsfree_lock')
          .then((res) => { if (!res.accepted) failLock(res.reason ?? 'unavailable'); })
          .catch(() => failLock('unavailable'));
        return;
      }
      if (event.code === talkCode && !lockedRef.current && !holdingRef.current) {
        activeTurnRef.current = true;
        holdingRef.current = true;
        onTurnStart();
        void onboardingVoiceGesture('ptt_down')
          .then((res) => { if (!res.accepted) fail(res.reason ?? 'unavailable', false); })
          .catch(() => fail('unavailable', false));
      }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      down.delete(event.code);
      if (event.code !== talkCode || !holdingRef.current) return;
      if (!lockedRef.current) release(step === 'screen_practice');
    };

    const onBlur = (): void => {
      down.clear();
      if (holdingRef.current && !lockedRef.current) release(false);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      mounted = false;
      down.clear();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    step, available, talkCode, commandCode, isLive, stateRef, holdingRef, lockedRef,
    activeTurnRef, contextRef, commitDraft, endCall, onTurnStart, setPttShared,
    setRefusal, setHandsFreeLocked,
  ]);
}
