import { useCallback, useEffect, useRef, useState } from 'react';

import type { SessionState, StateChangedPayload } from '../../../platform/tauri/event-contract.js';
import { on } from '../../../platform/tauri/events.js';
import {
  onboardingVoiceGesture,
  type OnboardingRefusalReason,
} from '../../../platform/tauri/onboarding-voice.js';
import { getState } from '../../../platform/tauri/state.js';
import { setVoiceMuted } from '../../../platform/tauri/voice.js';
import { useOnboardingVoiceKeys } from './useOnboardingVoiceKeys.js';
import { useScreenVoiceContext, type ScreenVoiceContext } from './useScreenVoiceContext.js';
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
  screenContextShared: boolean;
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
  step: 'voice' | 'hands_free' | 'screen_practice' | null,
  available: boolean,
  targets: readonly PracticeKey[],
  screenContext?: ScreenVoiceContext,
  readReleaseContext?: () => ScreenVoiceContext | undefined,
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
  const [pttShared, setPttShared] = useState(false);

  const draftRef = useRef('');
  const phaseRef = useRef<'idle' | 'user' | 'reply'>('idle');
  const spokeRef = useRef(false);
  const stateRef = useRef<SessionState>('idle');
  const holdingRef = useRef(false);
  const lockedRef = useRef(false);
  const activeTurnRef = useRef(false);
  const { contextRef, resetContext, screenContextShared: hfShared } = useScreenVoiceContext(
    screenContext, handsFreeLocked, setRefusal, readReleaseContext,
  );
  const commitDraft = useCallback((): void => {
    const trimmed = draftRef.current.trim();
    if (trimmed === '') return;
    draftRef.current = '';
    setDraftText('');
    setUserText(trimmed);
  }, []);

  const screenImage = screenContext?.image;
  useEffect(() => {
    if (screenImage && phaseRef.current === 'reply') { phaseRef.current = 'idle'; setReplyText(''); }
  }, [screenImage]);

  useEffect(() => {
    draftRef.current = ''; phaseRef.current = 'idle'; spokeRef.current = false; stateRef.current = 'idle';
    holdingRef.current = false; lockedRef.current = false; activeTurnRef.current = false;
    setSessionState('idle'); setMuted(false); setUnheard(false); setHandsFreeLocked(false); setLockedOnce(false);
    setDraftText(''); setUserText(''); setReplyText(''); setSpoke(false); setEndedAfterSpeech(false);
    setRefusal(null); setPttShared(false); resetContext();
    if (step === null) return undefined;

    let current = true;
    let heardState = false;
    const stops: Array<() => void> = [];
    const register = (p: Promise<() => void>): void => {
      void p.then((stop) => { if (!current) stop(); else stops.push(stop); });
    };

    const applySessionState = ({ state: next, mode }: StateChangedPayload): void => {
      stateRef.current = next;
      setSessionState(next);
      const ended = next === 'idle' || next === 'error';
      const handsFree = !ended && mode === 'hands_free';
      setHandsFreeLocked(handsFree);
      if (ended) {
        resetContext(); setPttShared(false); lockedRef.current = false; holdingRef.current = false;
      } else if (handsFree) {
        lockedRef.current = true; holdingRef.current = false; setLockedOnce(true);
      }
      if (next === 'ptt_arming' || next === 'ptt_capture') { phaseRef.current = 'idle'; setReplyText(''); }
      if (next === 'thinking' || next === 'speaking') commitDraft();
    };

    void on('state:changed', (snapshot) => {
      if (!current || (!activeTurnRef.current && snapshot.state !== 'idle')) return;
      heardState = true;
      applySessionState(snapshot);
    }).then((stop) => {
      if (!current) { stop(); return; }
      stops.push(stop);
      return getState().catch(() => null);
    }).then((initial) => {
      if (!current || !initial || heardState) return;
      setMuted(initial.muted);
      if (initial.state && (activeTurnRef.current || initial.state.state === 'idle')) applySessionState(initial.state);
    });

    register(on('voice:muted', ({ muted: nextMuted }) => { if (current) setMuted(nextMuted); }));
    register(on('voice:unheard', () => { if (current) setUnheard(true); }));
    register(on('voice:caption', ({ role, delta }) => {
      if (!current || !activeTurnRef.current || !delta) return;
      if (role === 'user') {
        if (phaseRef.current === 'reply') { setReplyText(''); draftRef.current = ''; }
        phaseRef.current = 'user';
        const next = `${draftRef.current}${delta}`.replace(/\s+/g, ' ').trimStart();
        draftRef.current = next;
        setDraftText(next);
        if (next.trim() !== '') { spokeRef.current = true; setSpoke(true); setUnheard(false); }
        return;
      }
      commitDraft();
      phaseRef.current = 'reply';
      setPttShared(false);
      setReplyText((prev) => `${prev}${delta}`.trimStart());
    }));
    register(on('voice:transcript', ({ conversationId, text }) => {
      if (!current || !activeTurnRef.current || conversationId !== 'onboarding-voice') return;
      const trimmed = text.trim();
      if (trimmed === '') return;
      draftRef.current = ''; setDraftText(''); setUserText(trimmed); spokeRef.current = true; setSpoke(true);
    }));
    register(on('perms:changed', (perms) => {
      if (current && (perms.platform !== 'macos' || perms.microphone === 'granted')) {
        setRefusal((prev) => (prev === 'microphone_permission' ? null : prev));
      }
    }));

    return () => {
      current = false;
      for (const stop of stops) stop();
      void onboardingVoiceGesture('leave').catch(() => undefined);
    };
  }, [step, commitDraft, resetContext]);

  const endCall = useCallback((): void => {
    commitDraft();
    if (spokeRef.current && step === 'hands_free') setEndedAfterSpeech(true);
    holdingRef.current = false; lockedRef.current = false;
    setHandsFreeLocked(false); setPttShared(false); resetContext();
    void onboardingVoiceGesture('end').catch(() => undefined);
  }, [commitDraft, step, resetContext]);

  const toggleMute = useCallback((nextMuted: boolean): void => {
    setMuted(nextMuted);
    void setVoiceMuted(nextMuted).catch(() => undefined);
  }, []);

  const onTurnStart = useCallback((): void => {
    setRefusal(null); setUnheard(false); setPttShared(false); phaseRef.current = 'idle'; setReplyText('');
  }, []);

  useOnboardingVoiceKeys({
    step, available, targets, isLive: isOnboardingVoiceLive,
    stateRef, holdingRef, lockedRef, activeTurnRef, contextRef,
    commitDraft, endCall, onTurnStart, setPttShared, setRefusal, setHandsFreeLocked,
  });

  return {
    sessionState, muted, unheard, handsFreeLocked, lockedOnce,
    screenContextShared: hfShared || pttShared,
    draftText, userText, replyText, spoke, endedAfterSpeech,
    completed: step === 'hands_free' ? lockedOnce && spoke : spoke,
    refusal, toggleMute, endCall,
  };
}
