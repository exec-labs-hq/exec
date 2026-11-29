import { describe, expect, it } from 'vitest';

import { hasFinishedOnboarding, onboardingForced, rememberOnboardingFinished, type OnboardingStoragePort } from '../model/onboarding-storage.js';
import { DEFAULT_VOICE_KEYS, holdMs, stepKeys } from '../model/voice-keys.js';

function memory(): OnboardingStoragePort & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe('onboarding storage', () => {
  it('shows once per account and remembers it', () => {
    const storage = memory();
    expect(hasFinishedOnboarding(storage, 'a')).toBe(false);
    rememberOnboardingFinished(storage, 'a');
    expect(hasFinishedOnboarding(storage, 'a')).toBe(true);
    expect(hasFinishedOnboarding(storage, 'b')).toBe(false);
  });

  it('treats missing or throwing storage as done so it never loops', () => {
    expect(hasFinishedOnboarding(null, 'a')).toBe(true);
    expect(hasFinishedOnboarding({ getItem: () => { throw new Error('blocked'); }, setItem: () => undefined }, 'a')).toBe(true);
  });

  it('forces only in dev builds with the flag on', () => {
    expect(onboardingForced({ DEV: true, VITE_EXEC_FORCE_ONBOARDING: 'true' })).toBe(true);
    expect(onboardingForced({ DEV: true, VITE_EXEC_FORCE_ONBOARDING: '1' })).toBe(true);
    expect(onboardingForced({ DEV: true, VITE_EXEC_FORCE_ONBOARDING: 'false' })).toBe(false);
    expect(onboardingForced({ DEV: false, VITE_EXEC_FORCE_ONBOARDING: 'true' })).toBe(false);
  });
});

describe('voice keys', () => {
  it('asks for the saved side', () => {
    expect(stepKeys('dictation', DEFAULT_VOICE_KEYS).map((k) => k.code)).toEqual(['ControlLeft']);
    expect(stepKeys('voice', DEFAULT_VOICE_KEYS).map((k) => k.code)).toEqual(['AltLeft']);
    const right = { ...DEFAULT_VOICE_KEYS, talkKeys: 'right_option' as const };
    expect(stepKeys('hands_free', right).map((k) => k.code)).toEqual(['AltRight', 'MetaRight']);
  });

  it('locks hands-free at once and holds the others', () => {
    expect(holdMs('hands_free')).toBe(0);
    expect(holdMs('voice')).toBeGreaterThan(0);
  });
});

describe('steps', () => {
  it('makes the bot before any step that sends voice to it', async () => {
    const { ONBOARDING_STEPS } = await import('../model/steps.js');
    expect(ONBOARDING_STEPS.indexOf('bot')).toBeGreaterThan(ONBOARDING_STEPS.indexOf('permissions'));
    expect(ONBOARDING_STEPS.indexOf('agents')).toBeGreaterThan(ONBOARDING_STEPS.indexOf('permissions'));
    expect(ONBOARDING_STEPS.indexOf('agents')).toBeLessThan(ONBOARDING_STEPS.indexOf('bot'));
    expect(ONBOARDING_STEPS.indexOf('bot')).toBeLessThan(ONBOARDING_STEPS.indexOf('dictation'));
  });
});
