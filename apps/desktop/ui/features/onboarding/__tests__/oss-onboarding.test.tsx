import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { setOssModeForTests } from '../../../platform/oss/oss-mode.js';
import type { OssProvidersPatch, OssProvidersStatus } from '../../../platform/oss/oss-providers.js';
import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import type * as SettingsPublic from '../../settings/public.js';
import type { BotCreation } from '../components/BotStepBody.js';
import { OnboardingGate } from '../components/OnboardingGate.js';
import type { OnboardingAccount } from '../model/account.js';
import { IDLE } from '../model/agent-setup.js';
import { ONBOARDING_STEPS, OSS_ONBOARDING_STEPS, onboardingStepsForMode } from '../model/steps.js';
import { DEFAULT_VOICE_KEYS, holdMs } from '../model/voice-keys.js';
import type { AgentSetup } from '../runtime/useAgentSetup.js';
import { resetVoiceLeaseForTest } from '../runtime/useOnboardingHold.js';
import { OnboardingScreen } from '../screens/OnboardingScreen.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const UNCONFIGURED_STATUS: OssProvidersStatus = {
  ossMode: true,
  gemini: { configured: false, maskedHint: null, source: 'none' },
  openrouter: { configured: false, maskedHint: null, source: 'none' },
};

const mocks = vi.hoisted(() => ({
  providersStatus: null as OssProvidersStatus | null,
  providersGet: vi.fn<() => Promise<OssProvidersStatus>>(),
  providersSave: vi.fn<(patch: OssProvidersPatch) => Promise<OssProvidersStatus>>(),
  dictationGesture: vi.fn(async () => ({ accepted: true })),
  voiceGesture: vi.fn(async () => ({ accepted: true })),
  pauseVoice: vi.fn(async () => undefined),
}));

vi.mock('@clerk/react', () => ({ useUser: () => ({ isLoaded: true, isSignedIn: false, user: null }) }));
vi.mock('../../../platform/oss/oss-providers.js', () => ({
  ossProvidersGet: () => mocks.providersGet(),
  ossProvidersSave: (patch: OssProvidersPatch) => mocks.providersSave(patch),
  onOssProvidersChanged: async () => () => undefined,
}));
vi.mock('../../../platform/tauri/onboarding-voice.js', () => ({
  onboardingDictationGesture: (...args: unknown[]) => mocks.dictationGesture(...(args as [])),
  onboardingVoiceGesture: (...args: unknown[]) => mocks.voiceGesture(...(args as [])),
}));
vi.mock('../../../platform/tauri/voice-settings.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  voiceKeysPause: mocks.pauseVoice,
  voiceSettingsGet: async () => ({ preferences: {}, active: true, voices: [], wakeStatus: 'off' }),
  voiceSettingsSet: async (preferences: unknown) => ({ preferences, active: true, voices: [], wakeStatus: 'off' }),
}));
vi.mock('../../../platform/tauri/voice.js', () => ({ endSession: async () => undefined, setVoiceMuted: async () => undefined }));
vi.mock('../../../platform/tauri/dictation.js', () => ({
  dictationAct: async () => undefined, dictationView: async () => ({ pill: null }), onDictationView: async () => () => undefined,
}));
vi.mock('../../../platform/tauri/events.js', () => ({ on: async () => () => undefined }));
vi.mock('../../../platform/tauri/state.js', () => ({ getState: async () => ({ state: null, error: null, muted: false }) }));

const botCreation: BotCreation = {
  created: null, draft: { title: 'Atlas', description: '', appearance: 'teal' }, setDraft: () => undefined,
  saving: false, error: null, blocker: null, engineName: 'Codex', engineId: 'codex', engineModel: null, create: async () => true,
};
vi.mock('../../tasks/public.js', () => ({ useInlineBotCreation: () => botCreation }));

const agentSetup: AgentSetup = {
  rows: [], loaded: true, loadFailed: false, satisfied: true, failed: false, busy: () => null, entry: () => IDLE,
  refresh: vi.fn(async () => undefined), cancelInstall: vi.fn(),
  install: vi.fn(async () => undefined), signIn: vi.fn(async () => undefined), test: vi.fn(async () => undefined),
};
vi.mock('../runtime/useAgentSetup.js', () => ({ useAgentSetup: () => agentSetup }));
vi.mock('../runtime/useVoiceKeys.js', () => ({ useVoiceKeys: () => DEFAULT_VOICE_KEYS }));
vi.mock('../../settings/public.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SettingsPublic>()),
  usePermissionGrants: () => ({
    permissions: { platform: 'macos' as const, accessibility: 'granted' as const, screenRecording: 'granted' as const, microphone: 'granted' as const, inputMonitoring: 'granted' as const },
    settingUp: null, refresh: async () => undefined, setup: async () => undefined,
  }),
}));

const ossAccount: OnboardingAccount = { id: 'user_osslocal', firstName: null, displayName: 'Local workspace', email: null, imageUrl: null };

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onBotCreated = vi.fn<(identity: PersonalBotIdentity) => void>();

const stepForm = (): HTMLFormElement => host.querySelector<HTMLFormElement>('section form')!;
const submitButton = (): HTMLButtonElement => stepForm().querySelector<HTMLButtonElement>('button[type="submit"]')!;
const skipButton = (): HTMLButtonElement | null =>
  [...stepForm().querySelectorAll<HTMLButtonElement>('button[type="button"]')].find(
    (btn) => btn.textContent === 'Skip for now',
  ) ?? null;
const headingText = (): string => host.querySelector('section h1')?.textContent ?? '';

async function advanceSteps(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await act(async () => { submitButton().form!.requestSubmit(); });
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  vi.stubEnv('VITE_EXEC_FORCE_ONBOARDING', 'false');
  window.localStorage.clear();
  resetVoiceLeaseForTest();
  setOssModeForTests(null);
  mocks.providersStatus = structuredClone(UNCONFIGURED_STATUS);
  mocks.providersGet.mockReset().mockImplementation(async () => mocks.providersStatus!);
  mocks.providersSave.mockReset().mockImplementation(async (patch) => {
    const next: OssProvidersStatus = {
      ossMode: true,
      gemini: patch.geminiApiKey
        ? { configured: true, maskedHint: `****${patch.geminiApiKey.slice(-4)}`, source: 'saved' }
        : mocks.providersStatus!.gemini,
      openrouter: patch.openrouterApiKey
        ? { configured: true, maskedHint: `****${patch.openrouterApiKey.slice(-4)}`, source: 'saved' }
        : mocks.providersStatus!.openrouter,
    };
    mocks.providersStatus = next;
    return next;
  });
  mocks.dictationGesture.mockClear();
  mocks.voiceGesture.mockClear();
  agentSetup.loaded = true;
  agentSetup.satisfied = true;
  agentSetup.failed = false;
  botCreation.draft = { title: 'Atlas', description: '', appearance: 'teal' };
  botCreation.blocker = null;
  onClose.mockReset();
  onBotCreated.mockReset();
  vi.stubGlobal('matchMedia', () => ({
    matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  setOssModeForTests(null);
  resetVoiceLeaseForTest();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('preserves exact 13-step Commercial flow without oss_keys when OSS mode is off', async () => {
  setOssModeForTests(false);
  expect(ONBOARDING_STEPS).toHaveLength(13);
  expect(onboardingStepsForMode(false)).toEqual(ONBOARDING_STEPS);
  expect(ONBOARDING_STEPS).not.toContain('oss_keys');

  await act(async () => {
    root.render(<OnboardingScreen account={ossAccount} onClose={onClose} onBotCreated={onBotCreated} />);
  });
  expect(mocks.providersGet).not.toHaveBeenCalled();
  await advanceSteps(12);
  expect(headingText()).toBe('You are all set');
});

test('opens OnboardingGate with oss_keys at Step 2, supports Skip for now on agents, and uses Open-source mode card fallback', async () => {
  setOssModeForTests(true);
  expect(OSS_ONBOARDING_STEPS).toHaveLength(14);
  expect(OSS_ONBOARDING_STEPS[1]).toBe('oss_keys');
  expect(OSS_ONBOARDING_STEPS[13]).toBe('ready');
  agentSetup.satisfied = false;
  botCreation.draft = { title: '', description: '', appearance: 'teal' };
  botCreation.blocker = 'no_agent';

  await act(async () => {
    root.render(<OnboardingGate onBotCreated={onBotCreated} />);
    for (let i = 0; i < 4; i += 1) await Promise.resolve();
  });
  expect(headingText()).toBe('Welcome to Exec');
  await advanceSteps(3);
  expect(headingText()).toBe('Set up a coding agent');
  expect(submitButton().disabled).toBe(true);
  expect(skipButton()?.textContent).toBe('Skip for now');
  await act(async () => { skipButton()!.click(); });
  expect(headingText()).toBe('Name your bot');
  const noBotSkip = [...stepForm().querySelectorAll<HTMLButtonElement>('button[type="button"]')].find(
    (btn) => btn.textContent === 'Continue without a bot',
  )!;
  await act(async () => { noBotSkip.click(); });
  await advanceSteps(8);
  expect(headingText()).toBe('You are all set');
  expect(host.querySelector('aside')?.textContent).toContain('Open-source mode');
  expect(host.querySelector('aside')?.textContent).not.toContain('Exec member');
  await advanceSteps(1);
  expect(window.localStorage.getItem('exec.onboarding.v1:user_osslocal')).toBe('done');
  expect(host.querySelector('dialog')).toBeNull();
});

test('runs tactile fallback when Step 2 is skipped, and enables live speech on Step 6 when Gemini key is saved on Step 2', async () => {
  vi.useFakeTimers();
  setOssModeForTests(true);
  await act(async () => {
    root.render(<OnboardingScreen account={ossAccount} onClose={onClose} onBotCreated={onBotCreated} />);
    await Promise.resolve();
  });

  await advanceSteps(5);
  expect(headingText()).toBe('Dictate anywhere');
  const status = stepForm().querySelector('[role="status"]')!;
  expect(status.textContent).toBe(
    'Try holding the key to feel the shortcut. Add your Gemini API key to turn on live speech.',
  );

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ControlLeft', key: 'Control', bubbles: true }));
    await vi.advanceTimersByTimeAsync(holdMs('dictation') + 20);
  });
  expect(mocks.dictationGesture).not.toHaveBeenCalledWith('down');
  expect(status.textContent).toBe('Shortcut practiced - live speech turns on once you add your Gemini key.');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ControlLeft', key: 'Control', bubbles: true })); });

  // One accessible button jumps straight back to the keys step, however far along the person is.
  const goToKeys = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Connect your API keys');
  expect(goToKeys).toBeDefined();
  await act(async () => { goToKeys!.click(); });
  expect(headingText()).toBe('Connect your API keys');
  const geminiInput = stepForm().querySelectorAll<HTMLInputElement>('input')[0]!;
  await act(async () => { setInputValue(geminiInput, 'AIzaSyLiveSpeech1234'); });
  await act(async () => { submitButton().form!.requestSubmit(); await Promise.resolve(); });
  expect(headingText()).toBe('Allow access');
  await advanceSteps(3);
  expect(headingText()).toBe('Dictate anywhere');

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ControlLeft', key: 'Control', bubbles: true }));
    await vi.advanceTimersByTimeAsync(holdMs('dictation') + 20);
  });
  expect(mocks.dictationGesture).toHaveBeenCalledWith('down');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ControlLeft', key: 'Control', bubbles: true })); });
});

test('updates decorative right-side showcase live on Step 2, saves entered API keys, and supports Skip for now and error recovery', async () => {
  setOssModeForTests(true);
  await act(async () => { root.render(<OnboardingScreen account={ossAccount} onClose={onClose} onBotCreated={onBotCreated} />); });

  await advanceSteps(1);
  expect(headingText()).toBe('Connect your API keys');
  expect(submitButton().textContent).toBe('Continue');
  expect(skipButton()).toBeNull();

  const aside = host.querySelector('aside')!;
  expect(aside.getAttribute('aria-hidden')).toBe('true');
  expect(aside.textContent).toContain('Local core ready');
  expect(aside.querySelector('[data-provider="gemini"]')?.getAttribute('data-highlighted')).toBe('false');

  const inputs = stepForm().querySelectorAll<HTMLInputElement>('input');
  const [geminiInput, openrouterInput] = [inputs[0]!, inputs[1]!];
  expect(geminiInput.type).toBe('password');
  expect(geminiInput.className).toContain('h-7');

  const showGeminiBtn = stepForm().querySelector<HTMLButtonElement>('button[aria-label="Show Google Gemini API key"]')!;
  await act(async () => { showGeminiBtn.click(); });
  expect(geminiInput.type).toBe('text');

  await act(async () => { geminiInput.focus(); setInputValue(geminiInput, 'AIzaSyTestKey1234'); });
  expect(submitButton().textContent).toBe('Save & continue');
  expect(skipButton()?.textContent).toBe('Skip for now');
  expect(aside.textContent).toContain('1 of 2 keys ready');
  expect(aside.querySelector('[data-provider="gemini"]')?.getAttribute('data-highlighted')).toBe('true');

  await act(async () => { setInputValue(openrouterInput, 'sk-or-v1-test5678'); });
  expect(aside.textContent).toContain('All keys ready');

  mocks.providersSave.mockRejectedValueOnce(new Error('disk error'));
  await act(async () => { submitButton().form!.requestSubmit(); });
  expect(headingText()).toBe('Connect your API keys');
  expect(stepForm().querySelector('[role="alert"]')?.textContent).toContain("Couldn't save provider keys");

  await act(async () => { submitButton().form!.requestSubmit(); });
  expect(mocks.providersSave).toHaveBeenLastCalledWith({ geminiApiKey: 'AIzaSyTestKey1234', openrouterApiKey: 'sk-or-v1-test5678' });
  expect(headingText()).toBe('Allow access');

  const backBtn = host.querySelector<HTMLButtonElement>('header button[aria-label="Back"]')!;
  await act(async () => { backBtn.click(); });
  expect(headingText()).toBe('Connect your API keys');
  expect(stepForm().textContent).toContain('Configured - ****1234');

  mocks.providersSave.mockClear();
  const refreshedGeminiInput = stepForm().querySelectorAll<HTMLInputElement>('input')[0]!;
  await act(async () => { setInputValue(refreshedGeminiInput, 'AIzaUnsavedDraft'); });
  expect(skipButton()).not.toBeNull();
  await act(async () => { skipButton()!.click(); });
  expect(mocks.providersSave).not.toHaveBeenCalled();
  expect(headingText()).toBe('Allow access');
});
