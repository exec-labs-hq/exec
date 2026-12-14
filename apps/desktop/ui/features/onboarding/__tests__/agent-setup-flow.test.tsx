import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessInventoryItem } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type * as AgentsPublic from '../../agents/public.js';
import type * as SettingsPublic from '../../settings/public.js';
import { SETUP_AGENT_IDS } from '../model/agent-setup.js';
import { DEFAULT_VOICE_KEYS } from '../model/voice-keys.js';
import { useAgentSetup, type AgentSetup } from '../runtime/useAgentSetup.js';
import { OnboardingScreen } from '../screens/OnboardingScreen.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  inventory: vi.fn(),
  install: vi.fn(),
  signIn: vi.fn(),
  verify: vi.fn(),
  resetReadyHarnesses: vi.fn(),
}));
vi.mock('../../../platform/tauri/harness/catalog.js', () => ({ getHarnessInventory: mocks.inventory }));
vi.mock('../../../platform/tauri/harness/configuration.js', () => ({
  installHarness: mocks.install, startHarnessSignIn: mocks.signIn, verifyHarnessConnection: mocks.verify,
}));
vi.mock('../../agents/public.js', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof AgentsPublic;
  return {
    ...actual,
    resetReadyHarnesses: (...args: Parameters<typeof actual.resetReadyHarnesses>) => {
      mocks.resetReadyHarnesses(...args);
      return actual.resetReadyHarnesses(...args);
    },
  };
});
vi.mock('../runtime/useVoiceKeys.js', () => ({ useVoiceKeys: () => DEFAULT_VOICE_KEYS }));
vi.mock('../../settings/public.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SettingsPublic>()),
  usePermissionGrants: () => ({
    permissions: { platform: 'macos', accessibility: 'granted', screenRecording: 'not_granted', microphone: 'granted', inputMonitoring: 'granted' },
    settingUp: null, refresh: async () => undefined, setup: async () => undefined,
  }),
}));

const agent = (over: Partial<HarnessInventoryItem> = {}): HarnessInventoryItem => ({
  harnessId: 'antigravity_cli', displayName: 'Antigravity CLI', detected: false, enabled: false, readiness: 'not_installed',
  configuration: [{ id: 'login', kind: 'sign_in' }], ...over,
} as unknown as HarnessInventoryItem);

let setup: AgentSetup; let host: HTMLDivElement; let root: ReturnType<typeof createRoot>;
function Probe({ active }: { active: boolean }): null { setup = useAgentSetup(active); return null; }
const mount = async (active = true): Promise<void> => { await act(async () => root.render(<Probe active={active} />)); };

beforeEach(() => { vi.clearAllMocks(); host = document.createElement('div'); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

test('offers install and requires a working coding agent with no skip button', async () => {
  mocks.inventory.mockResolvedValue({ items: [agent()] });
  mocks.install.mockResolvedValue(undefined);
  document.body.append(host);
  const account = { id: 'preview', displayName: 'Maya Chen', firstName: 'Maya', email: null, imageUrl: null };
  await act(async () => root.render(<OnboardingScreen account={account} onClose={vi.fn()} onBotCreated={vi.fn()} />));
  const form = host.querySelector('form')!;
  await act(async () => form.requestSubmit());
  await act(async () => form.requestSubmit());
  expect(host.querySelector('h1')?.textContent).toBe('Set up a coding agent');
  expect(form.textContent).toContain('Not installed');
  expect(form.textContent).toContain('Configure at least one coding agent to continue.');
  expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  const button = (name: string) => Array.from(form.querySelectorAll('button')).find((item) => item.textContent === name);
  expect(button('Skip for now')).toBeUndefined();
  expect(button('Continue anyway')).toBeUndefined();
  await act(async () => button('Install')?.click());
  expect(mocks.install).toHaveBeenCalledWith('antigravity_cli');
  await act(async () => form.requestSubmit());
  expect(host.querySelector('h1')?.textContent).toBe('Set up a coding agent');
});

test('nothing is read while the step is not showing', async () => {
  mocks.inventory.mockResolvedValue({ items: [agent()] });
  await mount(false);
  expect(mocks.inventory).not.toHaveBeenCalled();
});

test('install, sign in, then a passing test enables the agent and satisfies setup', async () => {
  mocks.inventory.mockResolvedValue({ items: [agent()] });
  mocks.install.mockResolvedValue(undefined);
  mocks.signIn.mockResolvedValue(undefined);
  await mount();
  expect(setup.rows[0]!.phase).toBe('install');
  expect(setup.satisfied).toBe(false);

  await act(async () => { await setup.install('antigravity_cli'); });
  expect(mocks.install).toHaveBeenCalledWith('antigravity_cli');
  expect(setup.busy(setup.rows[0]!)).toBe('waiting');

  mocks.inventory.mockResolvedValue({ items: [agent({ detected: true, readiness: 'needs_sign_in' })] });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(setup.rows[0]!.phase).toBe('connect');
  expect(setup.busy(setup.rows[0]!)).toBeNull();

  await act(async () => { await setup.signIn('antigravity_cli', 'login'); });
  expect(mocks.signIn).toHaveBeenCalledWith('antigravity_cli', 'login');

  const check = { ok: true, status: 'ready', latencyMs: 900, modelUsed: 'gemini-3.1-pro-low' };
  mocks.verify.mockResolvedValue({ check, inventory: { items: [agent({ detected: true, enabled: true, readiness: 'ready' })] } });
  await act(async () => { await setup.test('antigravity_cli'); });
  expect(mocks.verify).toHaveBeenCalledWith('antigravity_cli', true);
  expect(setup.rows[0]!.phase).toBe('ready');
  expect(setup.satisfied).toBe(true);
  expect(setup.entry('antigravity_cli').check).toEqual(check);
  expect(mocks.resetReadyHarnesses).toHaveBeenCalledTimes(1);
});

test('a failing test keeps setup unsatisfied and keeps the reason', async () => {
  mocks.inventory.mockResolvedValue({ items: [agent({ detected: true, readiness: 'needs_sign_in' })] });
  const check = { ok: false, status: 'sign_in_required', message: 'Sign in to Antigravity CLI first.', latencyMs: 300 };
  mocks.verify.mockResolvedValue({ check, inventory: { items: [agent({ detected: true })] } });
  await mount();
  await act(async () => { await setup.test('antigravity_cli'); });
  expect(setup.satisfied).toBe(false);
  expect(setup.entry('antigravity_cli').message).toBe('Sign in to Antigravity CLI first.');
  expect(setup.failed).toBe(true);
  expect(mocks.resetReadyHarnesses).not.toHaveBeenCalled();
});

test('an install that cannot start says why and can be retried', async () => {
  mocks.inventory.mockResolvedValue({ items: [agent()] });
  mocks.install.mockRejectedValue({ code: 'harness_install_busy' });
  await mount();
  await act(async () => { await setup.install('antigravity_cli'); });
  expect(setup.entry('antigravity_cli').message).toBe('Another install is opening. Try again.');
  expect(setup.busy(setup.rows[0]!)).toBeNull();
});

test('passing verifyHarnessConnection resets ready harnesses cache immediately without window focus', async () => {
  mocks.inventory.mockResolvedValue({ items: [agent({ detected: true, readiness: 'needs_sign_in' })] });
  await mount();

  const failedCheck = { ok: false, status: 'sign_in_required', message: 'Sign in first.', latencyMs: 250 };
  mocks.verify.mockResolvedValueOnce({ check: failedCheck, inventory: { items: [agent({ detected: true })] } });
  await act(async () => { await setup.test('antigravity_cli'); });
  expect(mocks.resetReadyHarnesses).not.toHaveBeenCalled();

  const passedCheck = { ok: true, status: 'ready', latencyMs: 600, modelUsed: 'gemini-3.1-pro-low' };
  mocks.verify.mockResolvedValueOnce({
    check: passedCheck,
    inventory: { items: [agent({ detected: true, enabled: true, readiness: 'ready' })] },
  });
  await act(async () => { await setup.test('antigravity_cli'); });
  expect(mocks.resetReadyHarnesses).toHaveBeenCalledTimes(1);
});

test('any ready registered agent satisfies setup including pi', async () => {
  mocks.inventory.mockResolvedValue({
    items: [
      ...SETUP_AGENT_IDS.map((harnessId) =>
        agent({ harnessId, displayName: harnessId, detected: false, enabled: false, readiness: 'not_installed' }),
      ),
      agent({ harnessId: 'pi', displayName: 'Pi', detected: true, enabled: true, readiness: 'ready', configuration: [] }),
    ],
  });
  await mount(true);
  expect(setup.satisfied).toBe(true);
});

test('install waiting timeout unblocks retry and enables continue anyway', async () => {
  vi.useFakeTimers();
  mocks.inventory.mockResolvedValue({ items: [agent()] });
  mocks.install.mockResolvedValue(undefined);
  await mount(true);

  await act(async () => { await setup.install('antigravity_cli'); });
  expect(setup.busy(setup.rows[0]!)).toBe('waiting');
  expect(setup.failed).toBe(false);

  await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
  expect(setup.busy(setup.rows[0]!)).toBeNull();
  expect(setup.failed).toBe(true);

  mocks.inventory.mockClear();
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
  expect(mocks.inventory).not.toHaveBeenCalled();
});

test('failed initial inventory fetch is not satisfied and marks setup failed', async () => {
  mocks.inventory.mockRejectedValueOnce(new Error('daemon unavailable'));
  await mount(true);
  expect(setup.satisfied).toBe(false);
  expect(setup.failed).toBe(true);
});

test('stale window focus refresh does not clobber newer passing verify result', async () => {
  const stale = agent({ detected: true, enabled: false, readiness: 'needs_sign_in' });
  mocks.inventory.mockResolvedValueOnce({ items: [stale] });
  await mount(true);
  expect(setup.rows[0]!.phase).toBe('connect');

  const { promise: focusPromise, resolve: resolveFocus } = Promise.withResolvers<{ items: HarnessInventoryItem[] }>();
  mocks.inventory.mockReturnValueOnce(focusPromise);
  await act(async () => { window.dispatchEvent(new Event('focus')); });

  const check = { ok: true, status: 'ready', latencyMs: 420, modelUsed: 'gemini-3.1-pro-low' };
  mocks.verify.mockResolvedValueOnce({
    check,
    inventory: { items: [agent({ detected: true, enabled: true, readiness: 'ready' })] },
  });
  await act(async () => { await setup.test('antigravity_cli'); });
  expect(setup.rows[0]!.phase).toBe('ready');
  expect(setup.satisfied).toBe(true);

  await act(async () => {
    resolveFocus({ items: [stale] });
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(setup.rows[0]!.phase).toBe('ready');
  expect(setup.satisfied).toBe(true);
});

test('check failure message strips em dashes and control characters', async () => {
  mocks.inventory.mockResolvedValue({ items: [agent({ detected: true, readiness: 'needs_sign_in' })] });
  mocks.verify.mockResolvedValueOnce({
    check: { ok: false, status: 'failed', message: 'Auth failed \u2014 token\u0007', latencyMs: 100 },
    inventory: { items: [agent({ detected: true })] },
  });
  await mount(true);
  await act(async () => { await setup.test('antigravity_cli'); });

  const message = setup.entry('antigravity_cli').message;
  expect(message).toBeTruthy();
  expect(message).not.toContain('\u2014');
  expect(message).not.toContain('\u0007');
});
