import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type * as ToastModule from '../../../components/toast.js';
import type { PersonalBotIdentity } from '../../../platform/tauri/harness/personal-identity.js';
import type * as SettingsPublic from '../../settings/public.js';
import type { BotCreation } from '../components/BotStepBody.js';
import type { OnboardingAccount } from '../model/account.js';
import { IDLE } from '../model/agent-setup.js';
import { DEFAULT_VOICE_KEYS } from '../model/voice-keys.js';
import type { AgentSetup } from '../runtime/useAgentSetup.js';
import { OnboardingScreen } from '../screens/OnboardingScreen.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

interface CreationState {
  created: PersonalBotIdentity | null;
  draft: BotCreation['draft'];
  saving: boolean;
  error: string | null;
  hasAgent: boolean;
  loadingAgent: boolean;
  engineName: string | null;
  engineId: string | null;
}

const store = vi.hoisted(() => {
  const initial: CreationState = {
    created: null, draft: { title: '', description: '', appearance: 'teal' }, saving: false, error: null,
    hasAgent: true, loadingAgent: false, engineName: 'Antigravity CLI', engineId: 'antigravity_cli',
  };
  let state: CreationState = { ...initial };
  const listeners = new Set<() => void>();
  const notify = (): void => { for (const listener of listeners) listener(); };
  return {
    get: (): CreationState => state,
    set: (patch: Partial<CreationState>): void => { state = { ...state, ...patch }; notify(); },
    reset: (over: Partial<CreationState> = {}): void => {
      state = { ...initial, draft: { ...initial.draft }, ...over };
      notify();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    createSpy: vi.fn<() => Promise<boolean>>(),
    showErrorToast: vi.fn(),
  };
});

vi.mock('../../tasks/public.js', () => ({
  useInlineBotCreation: (_accountId: string | null, onCreated: (identity: PersonalBotIdentity) => void): BotCreation => {
    const snap = useSyncExternalStore(store.subscribe, store.get);
    return {
      created: snap.created,
      draft: snap.draft,
      setDraft: (draft) => store.set({ draft, error: null }),
      saving: snap.saving,
      error: snap.error,
      blocker: !snap.hasAgent ? (snap.loadingAgent ? 'loading' : 'no_agent') : snap.draft.title.trim() === '' ? 'invalid' : null,
      engineName: snap.hasAgent ? snap.engineName : null,
      engineId: snap.hasAgent ? snap.engineId : null,
      create: async () => {
        const current = store.get();
        if (!current.hasAgent) {
          store.set({ error: 'Choose a coding agent to create this bot.' });
          return false;
        }
        const saved = await store.createSpy();
        if (saved) {
          const identity: PersonalBotIdentity = {
            conversationId: 'bot-1',
            scopeId: 'scope-1',
            title: current.draft.title.trim(),
            description: current.draft.description.trim(),
            harnessId: current.engineId ?? 'antigravity_cli',
            modelId: null,
            appearance: { preset: 'teal', isDefault: false },
          };
          store.set({ created: identity });
          onCreated(identity);
        }
        return saved;
      },
    };
  },
}));

const agentSetup: AgentSetup = {
  rows: [], loaded: true, loadFailed: false, satisfied: true, failed: false, busy: () => null, entry: () => IDLE,
  refresh: vi.fn().mockResolvedValue(undefined), cancelInstall: vi.fn(),
  install: vi.fn(async () => undefined), signIn: vi.fn(async () => undefined), test: vi.fn(async () => undefined),
};

vi.mock('../runtime/useAgentSetup.js', () => ({ useAgentSetup: () => agentSetup }));
vi.mock('../runtime/useVoiceKeys.js', () => ({ useVoiceKeys: () => DEFAULT_VOICE_KEYS }));

vi.mock('../../settings/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SettingsPublic>();
  return {
    ...actual,
    usePermissionGrants: () => ({
      permissions: { platform: 'macos' as const, accessibility: 'granted' as const, screenRecording: 'granted' as const, microphone: 'granted' as const, inputMonitoring: 'granted' as const },
      settingUp: null,
      refresh: async () => undefined,
      setup: async () => undefined,
    }),
  };
});

vi.mock('../../../components/toast.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ToastModule>();
  return {
    ...actual,
    showErrorToast: (...args: Parameters<typeof actual.showErrorToast>) => {
      store.showErrorToast(...args);
      return actual.showErrorToast(...args);
    },
  };
});

const account: OnboardingAccount = { id: 'acct-maya', displayName: 'Maya Chen', firstName: 'Maya', email: 'maya@exec.test', imageUrl: null };

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onBotCreated = vi.fn();

const stepForm = (): HTMLFormElement => host.querySelector<HTMLFormElement>('section form')!;
const submitButton = (): HTMLButtonElement => stepForm().querySelector<HTMLButtonElement>('button[type="submit"]')!;
const headingText = (): string => host.querySelector('section h1')?.textContent ?? '';
const backButton = (): HTMLButtonElement | undefined =>
  [...host.querySelectorAll<HTMLButtonElement>('header button')].find((b) => b.textContent?.includes('Back'));

async function mount(): Promise<void> {
  await act(async () => {
    root.render(<OnboardingScreen account={account} onClose={onClose} onBotCreated={onBotCreated} />);
  });
}

async function activatePrimary(): Promise<void> {
  const button = submitButton();
  await act(async () => {
    if (button.disabled) button.click();
    else button.form!.requestSubmit();
  });
}

async function typeBotName(name: string): Promise<void> {
  const input = stepForm().querySelector<HTMLInputElement>('input[placeholder="e.g. Atlas"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function advanceSteps(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await activatePrimary();
  }
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  store.reset();
  store.createSpy.mockResolvedValue(true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

test('the bot step requires a valid name, only offers Continue, and defers creation until step 12', async () => {
  await mount();
  await advanceSteps(3);
  expect(headingText()).toBe('Name your bot');
  expect(submitButton().disabled).toBe(true);

  await typeBotName('Atlas');
  expect(submitButton().textContent).toBe('Continue');
  expect(submitButton().disabled).toBe(false);

  await activatePrimary();
  expect(store.createSpy).not.toHaveBeenCalled();
});

test('step 12 refuses to silently discard a named bot when the agent is lost, yet finishes cleanly when no bot was drafted', async () => {
  await mount();
  await advanceSteps(3);
  await typeBotName('Atlas');
  await advanceSteps(8);
  expect(headingText()).toBe('You are all set');

  await act(async () => { store.set({ hasAgent: false }); });

  const primary = submitButton();
  const wasDisabled = primary.disabled;
  await activatePrimary();
  expect(onClose).not.toHaveBeenCalled();
  if (!wasDisabled) {
    const inlineAlert = host.querySelector('[role="alert"]')?.textContent?.trim() ?? '';
    expect(store.showErrorToast.mock.calls.length > 0 || inlineAlert.length > 0).toBe(true);
  }

  await act(async () => { root.unmount(); });
  window.localStorage.clear();
  onClose.mockClear();
  onBotCreated.mockClear();
  store.reset({ hasAgent: false });
  root = createRoot(host);

  await mount();
  await advanceSteps(3);
  expect(headingText()).toBe('Name your bot');
  const skipBot = [...stepForm().querySelectorAll<HTMLButtonElement>('button[type="button"]')].find(
    (b) => b.textContent === 'Continue without a bot',
  )!;
  await act(async () => { skipBot.click(); });
  await advanceSteps(7);
  expect(headingText()).toBe('You are all set');
  expect(submitButton().textContent).toBe('Start using Exec');
  expect(submitButton().disabled).toBe(false);

  await activatePrimary();
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onBotCreated).not.toHaveBeenCalled();
});

test('while saving on step 12, the form sets aria-busy, Back is disabled, and the scene aside is inert', async () => {
  await mount();
  await advanceSteps(3);
  await typeBotName('Atlas');
  await advanceSteps(8);
  expect(headingText()).toBe('You are all set');
  expect(backButton()?.disabled).toBe(false);

  await act(async () => { store.set({ saving: true }); });

  expect(submitButton().textContent).toBe('Creating your bot...');
  expect(submitButton().disabled).toBe(true);
  expect(stepForm().getAttribute('aria-busy')).toBe('true');
  expect(backButton()).toBeDefined();
  expect(backButton()!.disabled).toBe(true);

  const aside = host.querySelector<HTMLElement>('aside');
  expect(aside).not.toBeNull();
  expect(aside!.inert === true || aside!.hasAttribute('inert')).toBe(true);
});

test('step 4 (bot) and step 12 (ready) keep the lanyard card scene interactive for dragging until saving starts', async () => {
  await mount();
  await advanceSteps(3);
  const botAside = host.querySelector<HTMLElement>('aside');
  expect(botAside).not.toBeNull();
  expect(botAside!.inert === true || botAside!.hasAttribute('inert')).toBe(false);

  await typeBotName('Atlas');
  await advanceSteps(8);
  expect(headingText()).toBe('You are all set');
  const readyAside = host.querySelector<HTMLElement>('aside');
  expect(readyAside).not.toBeNull();
  expect(readyAside!.inert === true || readyAside!.hasAttribute('inert')).toBe(false);
});
