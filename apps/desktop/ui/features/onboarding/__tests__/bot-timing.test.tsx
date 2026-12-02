import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type * as ToastModule from '../../../components/toast.js';
import type { PersonalBotCreateRequest, PersonalBotIdentity, PersonalBotIdentityResult } from '../../../platform/tauri/harness/personal-identity.js';
import type { PermissionSnapshot } from '../../../platform/tauri/event-contract.js';
import type * as AgentsPublic from '../../agents/public.js';
import type * as SettingsPublic from '../../settings/public.js';
import { useInlineBotCreation as realUseInlineBotCreation } from '../../tasks/runtime/useInlineBotCreation.js';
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
  permissions: PermissionSnapshot;
}

const store = vi.hoisted(() => {
  const initial: CreationState = {
    created: null, draft: { title: '', description: '', appearance: 'teal' }, saving: false, error: null,
    hasAgent: true, loadingAgent: false, engineName: 'Antigravity CLI', engineId: 'antigravity_cli',
    permissions: { platform: 'macos', accessibility: 'granted', screenRecording: 'not_granted', microphone: 'granted', inputMonitoring: 'granted' },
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
    readyItems: [] as Array<{ harnessId: string; displayName: string; models?: Array<{ id: string; displayName: string; isDefault?: boolean }> }>,
    botCreateRpc: vi.fn<(req: PersonalBotCreateRequest) => Promise<PersonalBotIdentityResult>>(),
    rememberAgent: vi.fn(),
  };
});

vi.mock('../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalBotCreate: (req: PersonalBotCreateRequest) => store.botCreateRpc(req),
}));

vi.mock('../../agents/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentsPublic>();
  return {
    ...actual,
    useReadyHarnesses: () => ({ items: store.readyItems, status: 'ready' as const }),
    readLastChatAgent: () => null,
    rememberLastChatAgent: (...args: unknown[]) => store.rememberAgent(...args),
  };
});

vi.mock('../../tasks/public.js', () => ({
  useInlineBotCreation: (_accountId: string | null, onCreated: (identity: PersonalBotIdentity) => void): BotCreation => {
    const snap = useSyncExternalStore(store.subscribe, store.get);
    return {
      created: snap.created, draft: snap.draft,
      setDraft: (draft) => store.set({ draft, error: null }),
      saving: snap.saving, error: snap.error,
      blocker: !snap.hasAgent ? (snap.loadingAgent ? 'loading' : 'no_agent') : snap.draft.title.trim() === '' ? 'invalid' : null,
      engineName: snap.hasAgent ? snap.engineName : null,
      engineId: snap.hasAgent ? snap.engineId : null,
      engineModel: null,
      create: async () => {
        const current = store.get();
        if (!current.hasAgent) { store.set({ error: 'Choose a coding agent to create this bot.' }); return false; }
        const saved = await store.createSpy();
        if (saved) {
          const identity: PersonalBotIdentity = {
            conversationId: 'bot-1', scopeId: 'scope-1', title: current.draft.title.trim(), description: current.draft.description.trim(),
            harnessId: current.engineId ?? 'antigravity_cli', modelId: null, appearance: { preset: 'teal', isDefault: false },
          };
          store.set({ created: identity }); onCreated(identity);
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
vi.mock('../../settings/public.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SettingsPublic>()),
  usePermissionGrants: () => ({
    permissions: useSyncExternalStore(store.subscribe, store.get).permissions,
    settingUp: null, refresh: async () => undefined, setup: async () => undefined,
  }),
}));
vi.mock('../../../components/toast.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ToastModule>();
  return { ...actual, showErrorToast: (...args: Parameters<typeof actual.showErrorToast>) => { store.showErrorToast(...args); return actual.showErrorToast(...args); } };
});

const account: OnboardingAccount = { id: 'acct-maya', displayName: 'Maya Chen', firstName: 'Maya', email: 'maya@exec.test', imageUrl: null };

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onBotCreated = vi.fn();

const stepForm = (): HTMLFormElement => host.querySelector<HTMLFormElement>('section form')!;
const submitButton = (): HTMLButtonElement => stepForm().querySelector<HTMLButtonElement>('button[type="submit"]')!;
const headingText = (): string => host.querySelector('section h1')?.textContent ?? '';
const backButton = (): HTMLButtonElement | null =>
  host.querySelector<HTMLButtonElement>('header button[aria-label="Back"]');

const mount = () => act(async () => { root.render(<OnboardingScreen account={account} onClose={onClose} onBotCreated={onBotCreated} />); });
const activatePrimary = () => act(async () => {
  const button = submitButton();
  if (button.disabled) button.click(); else button.form!.requestSubmit();
});
const typeBotName = (name: string) => act(async () => {
  const input = stepForm().querySelector<HTMLInputElement>('input[placeholder="e.g. Atlas"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
async function advanceSteps(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) await activatePrimary();
}
beforeEach(() => {
  window.localStorage.clear(); vi.clearAllMocks(); store.reset();
  store.readyItems = []; store.createSpy.mockResolvedValue(true);
  vi.stubGlobal('matchMedia', () => ({
    matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove(); window.localStorage.clear(); vi.unstubAllGlobals();
});

test('the bot step requires a valid name, only offers Continue, and defers creation until the final step', async () => {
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

test('the final step refuses to silently discard a named bot when the agent is lost, yet finishes cleanly when no bot was drafted', async () => {
  await mount();
  await advanceSteps(3);
  await typeBotName('Atlas');
  await advanceSteps(9);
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
  await advanceSteps(8);
  expect(headingText()).toBe('You are all set');
  expect(submitButton().textContent).toBe('Start using Exec');
  expect(submitButton().disabled).toBe(false);

  await activatePrimary();
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onBotCreated).not.toHaveBeenCalled();
});

test('while saving on the final step, the form sets aria-busy, Back is disabled, and the scene aside is inert; bot/ready keep lanyard interactive before save', async () => {
  await mount();
  await advanceSteps(3);
  const botAside = host.querySelector<HTMLElement>('aside')!;
  expect(botAside.inert === true || botAside.hasAttribute('inert')).toBe(false);
  await typeBotName('Atlas');
  await advanceSteps(9);
  expect(headingText()).toBe('You are all set');
  const readyAside = host.querySelector<HTMLElement>('aside')!;
  expect(readyAside.inert === true || readyAside.hasAttribute('inert')).toBe(false);
  expect(backButton()?.disabled).toBe(false);

  await act(async () => { store.set({ saving: true }); });
  expect(submitButton().textContent).toBe('Creating your bot...');
  expect(submitButton().disabled).toBe(true);
  expect(stepForm().getAttribute('aria-busy')).toBe('true');
  expect(backButton()!.disabled).toBe(true);
  expect(readyAside.inert === true || readyAside.hasAttribute('inert')).toBe(true);
});

test('useInlineBotCreation syncs Step 3 fallback engine over stale Step 1 engine, preserves retry idempotency, and isolates accounts', async () => {
  let latest!: BotCreation;
  const createdSpy = vi.fn();
  function Probe({ acct }: { acct: string | null }): null {
    latest = realUseInlineBotCreation(acct, createdSpy);
    return null;
  }
  // Step 1 mounts with stale 'pi' fallback, then Step 3 configures default 'antigravity_cli'.
  store.readyItems = [{ harnessId: 'pi', displayName: 'Pi', models: [{ id: 'pi-1', displayName: 'Pi 1', isDefault: true }] }];
  await act(async () => { root.render(<Probe acct="acct-1" />); });
  await act(async () => { latest.setDraft({ title: 'Atlas', description: 'Helper', appearance: 'teal' }); });

  // Failed save on 'pi' does not permanently latch 'pi' when Step 3 updates fallback to 'antigravity_cli'.
  store.botCreateRpc.mockResolvedValueOnce({ ok: false, code: 'unavailable' });
  await act(async () => { expect(await latest.create()).toBe(false); });
  expect(store.botCreateRpc.mock.calls[0]![0].harness_id).toBe('pi');

  store.readyItems = [
    { harnessId: 'pi', displayName: 'Pi', models: [{ id: 'pi-1', displayName: 'Pi 1', isDefault: true }] },
    { harnessId: 'antigravity_cli', displayName: 'Antigravity CLI', models: [{ id: 'gemini-3.1-pro', displayName: 'Gemini', isDefault: true }] },
  ];
  await act(async () => { root.render(<Probe acct="acct-1" />); });
  expect(latest.engineId).toBe('antigravity_cli');

  // Uncertain network error reuses the exact same conversation_id on retry; post-save duplicate create() is a no-op.
  store.botCreateRpc
    .mockRejectedValueOnce(new Error('timeout'))
    .mockImplementation(async (req) => ({
      ok: true,
      identity: {
        conversationId: req.conversation_id ?? 'c1', scopeId: 's1', title: req.title, description: req.description,
        harnessId: req.harness_id, modelId: req.model_id, appearance: { preset: 'teal', isDefault: false },
      },
    }));
  await act(async () => { expect(await latest.create()).toBe(false); });
  const retryReq = store.botCreateRpc.mock.calls[1]![0];
  expect(retryReq.harness_id).toBe('antigravity_cli');
  expect(retryReq.model_id).toBe('gemini-3.1-pro');

  await act(async () => { expect(await latest.create()).toBe(true); });
  expect(store.botCreateRpc.mock.calls[2]![0].conversation_id).toBe(retryReq.conversation_id);
  await act(async () => { expect(await latest.create()).toBe(true); });
  expect(store.botCreateRpc).toHaveBeenCalledTimes(3);
  expect(latest.created?.harnessId).toBe('antigravity_cli');
  // Switching accountId isolates created bot and opens a clean draft.
  await act(async () => { root.render(<Probe acct="acct-2" />); });
  expect(latest.created).toBeNull();
  expect(latest.draft.title).toBe('');
});
