import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import type { OnboardingAccount } from '../model/account.js';
import type { OnboardingScreenProps } from '../screens/OnboardingScreen.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

interface FakeClerkUser {
  id: string;
  firstName: string | null;
  fullName: string | null;
  primaryEmailAddress: { emailAddress: string } | null;
  hasImage: boolean;
  imageUrl: string;
}

const SAMPLE_BOT: PersonalBotIdentity = {
  conversationId: 'conv_bot_1',
  scopeId: 'scope_1',
  harnessId: 'claude-code',
  modelId: null,
  title: 'Scout',
  description: 'Daily coding helper',
  appearance: { preset: 'octagon-teal', isDefault: false },
};

const mocks = vi.hoisted(() => ({
  clerkUser: null as FakeClerkUser | null,
  shouldThrow: false,
  screenSpy: vi.fn<(props: OnboardingScreenProps) => void>(),
  pause: vi.fn<(paused: boolean, lease?: number) => Promise<void>>(),
  endSession: vi.fn<() => Promise<void>>(),
  dictationAct: vi.fn<(action: 'dismiss' | 'retry') => Promise<void>>(),
  onboardingStateGet: vi.fn<(accountId: string) => Promise<{ completed: boolean } | null>>(),
}));

vi.mock('@clerk/react', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: mocks.clerkUser !== null, user: mocks.clerkUser }),
}));

vi.mock('../../../platform/tauri/voice-settings.js', () => ({ voiceKeysPause: mocks.pause }));
vi.mock('../../../platform/tauri/voice.js', () => ({ endSession: mocks.endSession }));
vi.mock('../../../platform/tauri/dictation.js', () => ({ dictationAct: mocks.dictationAct }));
vi.mock('../../../platform/tauri/onboarding-state.js', () => ({
  onboardingStateGet: (accountId: string) => mocks.onboardingStateGet(accountId),
}));

vi.mock('../screens/OnboardingScreen.js', () => ({
  OnboardingScreen: (props: OnboardingScreenProps): React.JSX.Element => {
    mocks.screenSpy(props);
    if (mocks.shouldThrow) throw new Error('onboarding screen render failure');
    return (
      <div data-testid="onboarding-screen" data-account-id={props.account.id}>
        <button type="button" data-testid="create-bot" onClick={() => props.onBotCreated(SAMPLE_BOT)}>
          Create bot
        </button>
        <button type="button" data-testid="close-onboarding" onClick={props.onClose}>Close</button>
      </div>
    );
  },
}));

import { OnboardingGate, useOnboardingActive, useVoiceUnlocked } from '../public.js';
import { resetVoiceLeaseForTest } from '../runtime/useOnboardingHold.js';

let host: HTMLDivElement;
let root: Root;
const onBotCreated = vi.fn<(identity: PersonalBotIdentity) => void>();

function makeClerkUser(overrides: Partial<FakeClerkUser> = {}): FakeClerkUser {
  return {
    id: 'user_1',
    firstName: 'Maya',
    fullName: 'Maya Lin',
    primaryEmailAddress: { emailAddress: 'maya@exec.test' },
    hasImage: true,
    imageUrl: 'https://img.exec.test/avatar.png',
    ...overrides,
  };
}

function GateHarness(): React.JSX.Element {
  return (
    <>
      <OnboardingGate onBotCreated={onBotCreated} />
      <output data-testid="onboarding-active">{String(useOnboardingActive())}</output>
      <output data-testid="voice-unlocked">{String(useVoiceUnlocked())}</output>
    </>
  );
}

async function renderGate(): Promise<void> {
  await act(async () => {
    root.render(<GateHarness />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubEnv('VITE_EXEC_FORCE_ONBOARDING', 'false');
  window.localStorage.clear();
  mocks.clerkUser = null;
  mocks.shouldThrow = false;
  mocks.screenSpy.mockReset();
  mocks.pause.mockReset().mockResolvedValue(undefined);
  mocks.endSession.mockReset().mockResolvedValue(undefined);
  mocks.dictationAct.mockReset().mockResolvedValue(undefined);
  mocks.onboardingStateGet.mockReset().mockResolvedValue(null);
  onBotCreated.mockReset();
  resetVoiceLeaseForTest();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  window.localStorage.clear();
  resetVoiceLeaseForTest();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test('renders nothing when Clerk useUser() returns { user: null }', async () => {
  mocks.clerkUser = null;
  await act(async () => { root.render(<OnboardingGate onBotCreated={onBotCreated} />); });

  expect(host.innerHTML).toBe('');
  expect(mocks.screenSpy).not.toHaveBeenCalled();
});

test('renders lazy OnboardingScreen once for an unfinished user, normalizes account, forwards onBotCreated, and hides on onClose', async () => {
  mocks.clerkUser = makeClerkUser({ id: 'user_fresh' });
  await renderGate();

  expect(mocks.screenSpy).toHaveBeenCalledTimes(1);
  const expectedAccount: OnboardingAccount = {
    id: 'user_fresh',
    firstName: 'Maya',
    displayName: 'Maya Lin',
    email: 'maya@exec.test',
    imageUrl: 'https://img.exec.test/avatar.png',
  };
  expect(mocks.screenSpy.mock.calls[0]?.[0]?.account).toEqual(expectedAccount);
  expect(host.querySelector('[data-testid="onboarding-screen"]')).not.toBeNull();

  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="create-bot"]')?.click(); });
  expect(onBotCreated).toHaveBeenCalledTimes(1);
  expect(onBotCreated).toHaveBeenCalledWith(SAMPLE_BOT);

  await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="close-onboarding"]')?.click(); });
  expect(host.querySelector('[data-testid="onboarding-screen"]')).toBeNull();
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('false');
});

test('drops Clerk placeholder imageUrl when hasImage is false and falls back displayName to email', async () => {
  mocks.clerkUser = makeClerkUser({
    id: 'user_no_photo',
    firstName: null,
    fullName: null,
    primaryEmailAddress: { emailAddress: 'solo@exec.test' },
    hasImage: false,
    imageUrl: 'https://img.clerk.com/default-placeholder.png',
  });
  await renderGate();

  expect(mocks.screenSpy).toHaveBeenCalled();
  expect(mocks.screenSpy.mock.lastCall?.[0]?.account).toEqual({
    id: 'user_no_photo',
    firstName: null,
    displayName: 'solo@exec.test',
    email: 'solo@exec.test',
    imageUrl: null,
  });
});

test('does not render OnboardingScreen when exec.onboarding.v1:<id> is already done in localStorage', async () => {
  window.localStorage.setItem('exec.onboarding.v1:user_done', 'done');
  mocks.clerkUser = makeClerkUser({ id: 'user_done' });

  await act(async () => { root.render(<OnboardingGate onBotCreated={onBotCreated} />); });

  expect(host.innerHTML).toBe('');
  expect(mocks.screenSpy).not.toHaveBeenCalled();
});

test('closes OnboardingScreen automatically when another window marks exec.onboarding.v1:<id> done via StorageEvent', async () => {
  mocks.clerkUser = makeClerkUser({ id: 'user_sync' });
  await renderGate();
  expect(host.querySelector('[data-testid="onboarding-screen"]')).not.toBeNull();

  await act(async () => {
    window.localStorage.setItem('exec.onboarding.v1:other_user', 'done');
    window.dispatchEvent(new StorageEvent('storage', { key: 'exec.onboarding.v1:other_user', newValue: 'done' }));
  });
  expect(host.querySelector('[data-testid="onboarding-screen"]')).not.toBeNull();

  await act(async () => {
    window.localStorage.setItem('exec.onboarding.v1:user_sync', 'done');
    window.dispatchEvent(new StorageEvent('storage', { key: 'exec.onboarding.v1:user_sync', newValue: 'done' }));
  });
  expect(host.querySelector('[data-testid="onboarding-screen"]')).toBeNull();
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('false');
});

test('steps aside without marking localStorage done when OnboardingScreen throws during render', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mocks.clerkUser = makeClerkUser({ id: 'user_crash' });
  mocks.shouldThrow = true;

  await renderGate();

  expect(host.querySelector('[data-testid="onboarding-screen"]')).toBeNull();
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('false');
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('true');
  expect(window.localStorage.getItem('exec.onboarding.v1:user_crash')).toBeNull();
});

test('clears stale localStorage and opens onboarding when native app_data_dir store reports unfinished', async () => {
  window.localStorage.setItem('exec.onboarding.v1:user_stale', 'done');
  mocks.onboardingStateGet.mockResolvedValue({ completed: false });
  mocks.clerkUser = makeClerkUser({ id: 'user_stale' });

  await renderGate();

  expect(mocks.onboardingStateGet).toHaveBeenCalledWith('user_stale');
  expect(window.localStorage.getItem('exec.onboarding.v1:user_stale')).toBeNull();
  expect(host.querySelector('[data-testid="onboarding-screen"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('true');
});

test('hydrates localStorage and keeps onboarding closed when native app_data_dir store reports completed', async () => {
  mocks.onboardingStateGet.mockResolvedValue({ completed: true });
  mocks.clerkUser = makeClerkUser({ id: 'user_returning' });

  await renderGate();

  expect(mocks.onboardingStateGet).toHaveBeenCalledWith('user_returning');
  expect(window.localStorage.getItem('exec.onboarding.v1:user_returning')).toBe('done');
  expect(host.querySelector('[data-testid="onboarding-screen"]')).toBeNull();
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('false');
});
