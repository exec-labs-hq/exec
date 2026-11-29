import { useCallback, useEffect, useRef, useState } from 'react';

import type { SessionState } from '../../../platform/tauri/event-contract.js';
import { on } from '../../../platform/tauri/events.js';
import {
  onboardingVoiceGesture,
  type OnboardingRefusalReason,
} from '../../../platform/tauri/onboarding-voice.js';
import { getState } from '../../../platform/tauri/state.js';
import { setVoiceMuted } from '../../../platform/tauri/voice.js';
import type { PracticeKey } from '../model/voice-keys.js';
const LIVE_STATES: Partial<Record<SessionState, true>> = {
  listening: true, ptt_capture: true, ptt_arming: true, handsfree_locked: true,
  on_call: true, thinking: true, speaking: true, acting: true,
};

export const isOnboardingVoiceLive = (state: SessionState): boolean => LIVE_STATES[state] === true;

export interface OnboardingVoiceState {
  sessionState: SessionState;
  muted: boolean;
  unheard: boolean;
  handsFreeLocked: boolean;
  lockedOnce: boolean;
  draftText: string;
  userText: string;
  replyText: string;
  spoke: boolean;
  endedAfterSpeech: boolean;
  completed: boolean;
  refusal: OnboardingRefusalReason | null;
  toggleMute: (muted: boolean) => void;
  endCall: () => void;
}

/**
 * Drives real push-to-talk (`voice`) and hands-free (`hands_free`) conversation practice
 * during onboarding, streaming user words into the input box and Exec's spoken reply into the chat.
 */
export function useOnboardingVoice(
  step: 'voice' | 'hands_free' | null,
  available: boolean,
  targets: readonly PracticeKey[],
): OnboardingVoiceState {
  const [sessionState, setSessionState] = useState<SessionState>('idle');
  const [muted, setMuted] = useState(false);
  const [unheard, setUnheard] = useState(false);
  const [handsFreeLocked, setHandsFreeLocked] = useState(false);
  const [lockedOnce, setLockedOnce] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [userText, setUserText] = useState('');
  const [replyText, setReplyText] = useState('');
  const [spoke, setSpoke] = useState(false);
  const [endedAfterSpeech, setEndedAfterSpeech] = useState(false);
  const [refusal, setRefusal] = useState<OnboardingRefusalReason | null>(null);

  const draftRef = useRef('');
  const phaseRef = useRef<'idle' | 'user' | 'reply'>('idle');
  const spokeRef = useRef(false);
  const stateRef = useRef<SessionState>('idle');
  const holdingRef = useRef(false);
  const lockedRef = useRef(false);
  const activeTurnRef = useRef(false);
  const commitDraft = useCallback((): void => {
    const trimmed = draftRef.current.trim();
    if (trimmed === '') return;
    draftRef.current = '';
    setDraftText('');
    setUserText(trimmed);
  }, []);

  useEffect(() => {
    draftRef.current = ''; phaseRef.current = 'idle'; spokeRef.current = false; stateRef.current = 'idle';
    holdingRef.current = false; lockedRef.current = false; activeTurnRef.current = false;
    setSessionState('idle'); setMuted(false); setUnheard(false); setHandsFreeLocked(false); setLockedOnce(false);
    setDraftText(''); setUserText(''); setReplyText(''); setSpoke(false); setEndedAfterSpeech(false); setRefusal(null);

    if (step === null) return undefined;

    let current = true;
    let heardState = false;
    const stops: Array<() => void> = [];

    const applySessionState = (next: SessionState): void => {
      stateRef.current = next;
      setSessionState(next);
      if (next === 'handsfree_locked') {
        lockedRef.current = true;
        setHandsFreeLocked(true);
        setLockedOnce(true);
      } else if (next === 'idle' || next === 'error') {
        lockedRef.current = false;
        holdingRef.current = false;
        setHandsFreeLocked(false);
      }
      if (next === 'thinking' || next === 'speaking') {
        commitDraft();
      }
    };

    void on('state:changed', ({ state }) => {
      if (!current) return;
      if (!activeTurnRef.current && state !== 'idle') return;
      heardState = true;
      applySessionState(state);
    }).then((stop) => {
      if (!current) { stop(); return; }
      stops.push(stop);
      return getState().catch(() => null);
    }).then((initial) => {
      if (!current || !initial || heardState) return;
      setMuted(initial.muted);
      if (initial.state && (activeTurnRef.current || initial.state.state === 'idle')) {
        applySessionState(initial.state.state);
      }
    });

    void on('voice:muted', ({ muted: nextMuted }) => {
      if (current) setMuted(nextMuted);
    }).then((stop) => { if (!current) stop(); else stops.push(stop); });

    void on('voice:unheard', () => {
      if (current) setUnheard(true);
    }).then((stop) => { if (!current) stop(); else stops.push(stop); });

    void on('voice:caption', ({ role, delta }) => {
      if (!current || !activeTurnRef.current || !delta) return;
      if (role === 'user') {
        if (phaseRef.current === 'reply') {
          setReplyText('');
          draftRef.current = '';
        }
        phaseRef.current = 'user';
        const next = `${draftRef.current}${delta}`.replace(/\s+/g, ' ').trimStart();
        draftRef.current = next;
        setDraftText(next);
        if (next.trim() !== '') {
          spokeRef.current = true;
          setSpoke(true);
          setUnheard(false);
        }
        return;
      }
      commitDraft();
      phaseRef.current = 'reply';
      setReplyText((prev) => `${prev}${delta}`.trimStart());
    }).then((stop) => { if (!current) stop(); else stops.push(stop); });

    void on('voice:transcript', ({ conversationId, text }) => {
      if (!current || conversationId !== 'onboarding-voice') return;
      const trimmed = text.trim();
      if (trimmed === '') return;
      draftRef.current = '';
      setDraftText('');
      setUserText(trimmed);
      spokeRef.current = true;
      setSpoke(true);
    }).then((stop) => { if (!current) stop(); else stops.push(stop); });

    return () => {
      current = false;
      for (const stop of stops) stop();
      void onboardingVoiceGesture('leave').catch(() => undefined);
    };
  }, [step, commitDraft]);

  const endCall = useCallback((): void => {
    commitDraft();
    if (spokeRef.current && step === 'hands_free') setEndedAfterSpeech(true);
    holdingRef.current = false;
    lockedRef.current = false;
    setHandsFreeLocked(false);
    void onboardingVoiceGesture('end').catch(() => undefined);
  }, [commitDraft, step]);

  const toggleMute = useCallback((nextMuted: boolean): void => {
    setMuted(nextMuted);
    void setVoiceMuted(nextMuted).catch(() => undefined);
  }, []);

  const talkCode = targets[0]?.code ?? null;
  const commandCode = step === 'hands_free' ? targets[1]?.code ?? null : null;

  useEffect(() => {
    if (step === null || !available || talkCode === null) return undefined;
    let mounted = true;
    const down = new Set<string>();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        down.clear();
        if (lockedRef.current || holdingRef.current || isOnboardingVoiceLive(stateRef.current)) {
          endCall();
        }
        return;
      }
      if (event.code !== talkCode && event.code !== commandCode) {
        if (holdingRef.current && !lockedRef.current) {
          holdingRef.current = false;
          void onboardingVoiceGesture('end').catch(() => undefined);
        }
        return;
      }
      if (event.repeat || down.has(event.code)) return;
      down.add(event.code);

      const fail = (reason: OnboardingRefusalReason, resetLock: boolean): void => {
        if (!mounted) return;
        if (resetLock) { lockedRef.current = false; setHandsFreeLocked(false); } else holdingRef.current = false;
        setRefusal(reason);
      };
      if (step === 'hands_free' && commandCode !== null && down.has(talkCode) && down.has(commandCode)) {
        if (lockedRef.current) return;
        activeTurnRef.current = true; lockedRef.current = true; holdingRef.current = false;
        setHandsFreeLocked(true); setLockedOnce(true); setRefusal(null); setUnheard(false);
        void onboardingVoiceGesture('handsfree_lock')
          .then((res) => { if (!res.accepted) fail(res.reason ?? 'unavailable', true); })
          .catch(() => fail('unavailable', true));
        return;
      }
      if (event.code === talkCode && !lockedRef.current && !holdingRef.current) {
        activeTurnRef.current = true; holdingRef.current = true; setRefusal(null); setUnheard(false);
        void onboardingVoiceGesture('ptt_down')
          .then((res) => { if (!res.accepted) fail(res.reason ?? 'unavailable', false); })
          .catch(() => fail('unavailable', false));
      }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      down.delete(event.code);
      if (event.code !== talkCode || !holdingRef.current) return;
      holdingRef.current = false;
      if (!lockedRef.current) {
        commitDraft();
        void onboardingVoiceGesture('ptt_up').catch(() => undefined);
      }
    };

    const onBlur = (): void => {
      down.clear();
      if (holdingRef.current && !lockedRef.current) {
        holdingRef.current = false;
        commitDraft();
        void onboardingVoiceGesture('ptt_up').catch(() => undefined);
      }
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
  }, [step, available, talkCode, commandCode, commitDraft, endCall]);

  const completed = step === 'hands_free' ? lockedOnce && spoke : spoke;
  return {
    sessionState, muted, unheard, handsFreeLocked, lockedOnce,
    draftText, userText, replyText, spoke, endedAfterSpeech, completed, refusal,
    toggleMute, endCall,
  };
}
