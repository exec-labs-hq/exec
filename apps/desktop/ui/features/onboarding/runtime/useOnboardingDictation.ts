import { useCallback, useEffect, useRef, useState } from 'react';

import {
  dictationAct,
  dictationView,
  onDictationView,
  type DictationAction,
  type DictationPillName,
} from '../../../platform/tauri/dictation.js';
import { on } from '../../../platform/tauri/events.js';
import {
  onboardingDictationGesture,
  type OnboardingRefusalReason,
} from '../../../platform/tauri/onboarding-voice.js';
import type { PracticeKey } from '../model/voice-keys.js';

export interface OnboardingDictationState {
  text: string;
  setText: (next: string) => void;
  pill: DictationPillName | null;
  dictated: boolean;
  emptyTake: boolean;
  refusal: OnboardingRefusalReason | null;
  onAction: (action: DictationAction) => void;
}

/**
 * Drives real dictation on the onboarding dictation step without touching the OS clipboard
 * or requiring macOS Accessibility / Input Monitoring grants.
 */
export function useOnboardingDictation(
  active: boolean,
  available: boolean,
  targetKey: PracticeKey | undefined,
): OnboardingDictationState {
  const [text, setText] = useState('');
  const [pill, setPill] = useState<DictationPillName | null>(null);
  const [dictated, setDictated] = useState(false);
  const [emptyTake, setEmptyTake] = useState(false);
  const [refusal, setRefusal] = useState<OnboardingRefusalReason | null>(null);

  const seenTakesRef = useRef(new Set<string>());
  const takeDeliveredRef = useRef(false);
  const cancelledRef = useRef(false);
  const prevPillRef = useRef<DictationPillName | null>(null);

  useEffect(() => {
    if (!active) {
      setPill(null);
      setEmptyTake(false);
      setRefusal(null);
      prevPillRef.current = null;
      return undefined;
    }

    let current = true;
    let heardPill = false;
    const stops: Array<() => void> = [];
    const applyPill = (next: DictationPillName | null): void => {
      const prev = prevPillRef.current;
      prevPillRef.current = next;
      setPill(next);
      if (prev === 'transcribing' && next === null && !takeDeliveredRef.current && !cancelledRef.current) {
        setEmptyTake(true);
      }
    };

    void onDictationView((view) => {
      if (!current) return;
      heardPill = true;
      applyPill(view.pill);
    }).then((stop) => {
      if (!current) { stop(); return; }
      stops.push(stop);
      return dictationView().catch(() => ({ pill: null }));
    }).then((initial) => {
      if (current && initial && !heardPill) applyPill(initial.pill);
    });

    void on('dictation:onboarding', ({ takeId, text: incoming }) => {
      if (!current || seenTakesRef.current.has(takeId)) return;
      if (seenTakesRef.current.size >= 64) {
        const oldest = seenTakesRef.current.values().next().value;
        if (oldest !== undefined) seenTakesRef.current.delete(oldest);
      }
      seenTakesRef.current.add(takeId);
      const trimmed = incoming.trim();
      if (trimmed === '') return;
      takeDeliveredRef.current = true;
      setEmptyTake(false);
      setRefusal(null);
      setDictated(true);
      setText((prev) => (prev.trim() === '' ? trimmed : `${prev.trimEnd()} ${trimmed}`));
    }).then((stop) => {
      if (!current) stop();
      else stops.push(stop);
    });
    void on('perms:changed', (perms) => {
      if (!current) return;
      if (perms.platform !== 'macos' || perms.microphone === 'granted') {
        setRefusal((prev) => (prev === 'microphone_permission' ? null : prev));
      }
    }).then((stop) => { if (!current) stop(); else stops.push(stop); });

    return () => {
      current = false;
      for (const stop of stops) stop();
      void onboardingDictationGesture('leave').catch(() => undefined);
    };
  }, [active]);

  useEffect(() => {
    const code = targetKey?.code;
    if (!active || !available || !code) return undefined;
    let mounted = true;
    let holding = false;
    let pressGen = 0;
    let stopKind: 'abort' | 'cancel' = 'cancel';

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        ++pressGen; stopKind = 'cancel'; cancelledRef.current = true; holding = false;
        void onboardingDictationGesture('cancel').catch(() => undefined);
        return;
      }
      if (event.code === code) {
        if (event.repeat || holding) return;
        const gen = ++pressGen;
        stopKind = 'cancel'; holding = true; takeDeliveredRef.current = false; cancelledRef.current = false;
        setEmptyTake(false); setRefusal(null);
        void onboardingDictationGesture('down')
          .then((result) => {
            if (!mounted || pressGen !== gen) {
              if (result.accepted && !holding) void onboardingDictationGesture(stopKind).catch(() => undefined);
              else if (!result.accepted && mounted && !holding && !cancelledRef.current && result.reason === 'microphone_permission') {
                setRefusal('microphone_permission');
              }
              return;
            }
            if (result.accepted) return;
            holding = false;
            setRefusal(result.reason ?? 'unavailable');
          })
          .catch(() => { if (mounted && pressGen === gen) { holding = false; setRefusal('unavailable'); } });
        return;
      }
      if (holding) {
        ++pressGen; stopKind = 'abort'; cancelledRef.current = true; holding = false;
        void onboardingDictationGesture('abort').catch(() => undefined);
      }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code !== code || !holding) return;
      ++pressGen; stopKind = 'cancel'; holding = false;
      void onboardingDictationGesture('up').catch(() => undefined);
    };

    const onPointerDown = (): void => {
      if (!holding) return;
      ++pressGen; stopKind = 'abort'; cancelledRef.current = true; holding = false;
      void onboardingDictationGesture('abort').catch(() => undefined);
    };

    const onBlur = (): void => {
      if (!holding) return;
      ++pressGen; stopKind = 'cancel'; cancelledRef.current = true; holding = false;
      void onboardingDictationGesture('cancel').catch(() => undefined);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      ++pressGen; stopKind = 'cancel'; mounted = false; holding = false;
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [active, available, targetKey?.code]);

  const onAction = useCallback((action: DictationAction): void => {
    if (action === 'dismiss') cancelledRef.current = true;
    if (action === 'retry') {
      takeDeliveredRef.current = false;
      cancelledRef.current = false;
      setEmptyTake(false);
    }
    void dictationAct(action).catch(() => undefined);
  }, []);

  return { text, setText, pill, dictated, emptyTake, refusal, onAction };
}
