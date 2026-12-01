/** Every step of first-run onboarding, in order. The id doubles as the metric label, so keep it stable. */
export const ONBOARDING_STEPS = [
  'welcome',
  'permissions',
  'agents',
  'bot',
  'dictation',
  'voice',
  'hands_free',
  'screen_practice',
  'projects',
  'canvas',
  'video',
  'plans',
  'ready',
] as const;

export const OSS_ONBOARDING_STEPS = [
  'welcome',
  'oss_keys',
  'permissions',
  'agents',
  'bot',
  'dictation',
  'voice',
  'hands_free',
  'screen_practice',
  'projects',
  'canvas',
  'video',
  'plans',
  'ready',
] as const;

export type OnboardingStepId = (typeof OSS_ONBOARDING_STEPS)[number];

export const onboardingStepsForMode = (ossMode: boolean): readonly OnboardingStepId[] =>
  ossMode ? OSS_ONBOARDING_STEPS : ONBOARDING_STEPS;

/** The three steps that teach a held key. */
export type KeyStepId = Extract<OnboardingStepId, 'dictation' | 'voice' | 'hands_free'>;

export const isKeyStep = (step: OnboardingStepId): step is KeyStepId =>
  step === 'dictation' || step === 'voice' || step === 'hands_free';

export { STEP_COPY, type StepCopy } from './step-copy.js';
