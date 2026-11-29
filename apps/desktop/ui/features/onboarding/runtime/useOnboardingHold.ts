import { useEffect, useRef } from 'react';

import { createLogger } from '../../../platform/logging/index.js';
import { dictationAct } from '../../../platform/tauri/dictation.js';
import { endSession } from '../../../platform/tauri/voice.js';
import { voiceKeysPause } from '../../../platform/tauri/voice-settings.js';
import {
  resetVoiceLeaseStateForTest,
  setOnboardingActive,
  setVoiceUnlocked,
} from './active.js';

const log = createLogger('onboarding');

let nextLease = 0;
let queue: Promise<void> = Promise.resolve();
let pendingCount = 0;
let queueEpoch = 0;

function enqueueVoiceLock(paused: boolean, lease: number): Promise<boolean> {
  const epoch = queueEpoch;
  const invoke = (): Promise<boolean> => {
    try {
      return Promise.resolve(voiceKeysPause(paused, lease))
        .then(() => epoch === queueEpoch)
        .catch((error: unknown) => {
          log.warn('voice lock could not be updated', { error });
          return false;
        });
    } catch (error: unknown) {
      log.warn('voice lock could not be updated', { error });
      return Promise.resolve(false);
    }
  };
  const settle = (): void => {
    if (epoch === queueEpoch && pendingCount > 0) {
      pendingCount -= 1;
    }
  };
  if (pendingCount === 0) {
    pendingCount = 1;
    const run = invoke();
    queue = run.then(() => undefined).finally(settle);
    return run;
  }
  pendingCount += 1;
  const run = queue.then(() => (epoch === queueEpoch ? invoke() : false));
  queue = run.then(() => undefined).finally(settle);
  return run;
}

function stopLiveVoice(): void {
  try {
    void Promise.resolve(endSession()).catch(() => undefined);
  } catch {
    // Best-effort session teardown while locking voice.
  }
  try {
    void Promise.resolve(dictationAct('dismiss')).catch(() => undefined);
  } catch {
    // Best-effort dictation dismissal while locking voice.
  }
}

export function resetVoiceLeaseForTest(): void {
  queueEpoch += 1;
  nextLease = 0;
  pendingCount = 0;
  queue = Promise.resolve();
  resetVoiceLeaseStateForTest();
}

export interface VoiceUnlockInput {
  accountId: string | null;
  unlocked: boolean;
  onboardingOpen: boolean;
}

/**
 * Single-owner default-deny controller for native voice and dictation shortcuts.
 *
 * Signed-out renderers never unlock. Each signed-in `accountId` mints a monotonic `lease`, sends
 * serialized `voice_keys_pause` transitions in order, re-confirms unlock on window focus, and
 * re-locks on sign-out, account switch, `pagehide`, or unmount.
 */
export function useVoiceUnlock({ accountId, unlocked, onboardingOpen }: VoiceUnlockInput): void {
  const effectiveUnlocked = Boolean(accountId) && unlocked && !onboardingOpen;
  const effectivePaused = !effectiveUnlocked;
  const leaseRef = useRef<number | null>(null);

  useEffect(() => {
    setOnboardingActive(Boolean(accountId) && onboardingOpen);
    if (!effectiveUnlocked) {
      setVoiceUnlocked(false);
    }
    return () => {
      setOnboardingActive(false);
      setVoiceUnlocked(false);
    };
  }, [accountId, onboardingOpen, effectiveUnlocked]);

  useEffect(() => {
    if (accountId === null) {
      leaseRef.current = null;
      return;
    }
    const lease = ++nextLease;
    leaseRef.current = lease;
    return () => {
      leaseRef.current = null;
      stopLiveVoice();
      enqueueVoiceLock(true, lease);
    };
  }, [accountId]);

  useEffect(() => {
    const lease = leaseRef.current;
    if (accountId === null || lease === null) {
      setVoiceUnlocked(false);
      return;
    }

    let current = true;
    if (effectivePaused) {
      setVoiceUnlocked(false);
      stopLiveVoice();
      void enqueueVoiceLock(true, lease);
      return () => { current = false; };
    }

    const unlock = (): void => {
      void enqueueVoiceLock(false, lease).then((ok) => {
        if (ok && current && leaseRef.current === lease) {
          setVoiceUnlocked(true);
        }
      });
    };
    unlock();

    const onPageHide = (): void => {
      setVoiceUnlocked(false);
      try {
        void Promise.resolve(voiceKeysPause(true, lease)).catch(() => undefined);
      } catch {
        // Best-effort lock before unload.
      }
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('focus', unlock);
    return () => {
      current = false;
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('focus', unlock);
    };
  }, [accountId, effectivePaused]);
}

/**
 * Convenience wrapper for single-account onboarding tests and callers: holds voice while `open` is
 * true and unlocks under a local lease once closed, re-locking on unmount.
 */
export function useOnboardingHold(open: boolean): void {
  useVoiceUnlock({ accountId: 'local', unlocked: !open, onboardingOpen: open });
}
