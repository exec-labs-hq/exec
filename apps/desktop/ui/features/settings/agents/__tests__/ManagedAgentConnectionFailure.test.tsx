import { act, useCallback, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessVerifyConnectionResult } from '../../../../platform/tauri/harness/configuration.js';
import { useManagedAgentConnections } from '../hooks/useManagedAgentConnections.js';

const mocks = vi.hoisted(() => ({
  verifyHarnessConnection: vi.fn(), setHarnessEnabled: vi.fn(), applyInventory: vi.fn(),
}));
vi.mock('../../../../platform/tauri/harness/configuration.js', () => mocks);

function agent(enabled = false): HarnessInventoryItem {
  return {
    harnessId: 'opencode', displayName: 'OpenCode', enabled, detected: true,
    readiness: 'ready', version: '2.3.0', tier: 'A', adapterVersion: 'test',
    configuration: [], models: [],
    capabilities: {
      authentication: 'native_cli', modelSelection: 'new_session', commandDiscovery: 'dynamic',
      approvals: 'native_interactive', questions: false, interrupt: true, persistentSessions: true,
      pluginsOrExtensions: true, executableCommands: true,
      terminalAssistantContract: 'required', nativeReconciliation: 'full',
    },
  };
}

function verified(item = agent()): HarnessVerifyConnectionResult {
  return {
    check: {
      harnessId: 'opencode', status: 'ready', ok: true, headline: 'Connected and ready',
      message: 'OpenCode answered the test request.', latencyMs: 30, checkedAtMs: 1,
    },
    inventory: { op: 'inventory.refresh', items: [item] },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let state: ReturnType<typeof useManagedAgentConnections>;
let selected: HarnessInventoryItem;
let error: string | null;
let selectAgent: (item: HarnessInventoryItem) => void;
let root: Root;
let host: HTMLDivElement;

function Host({ initial }: { initial: HarnessInventoryItem }) {
  const [current, setCurrent] = useState(initial);
  const [message, setMessage] = useState<string | null>(null);
  const applyInventory = useCallback((items: HarnessInventoryItem[]) => {
    mocks.applyInventory(items);
    setCurrent(previous => items.find(item => item.harnessId === previous.harnessId) ?? previous);
  }, []);
  state = useManagedAgentConnections(current, applyInventory, setMessage);
  selected = current;
  error = message;
  selectAgent = setCurrent;
  return <>{state.connectionChecks[current.harnessId]?.headline}{message}</>;
}

async function mount(initial = agent()) {
  await act(async () => root.render(<Host initial={initial} />));
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mocks.verifyHarnessConnection.mockResolvedValue(verified());
  mocks.setHarnessEnabled.mockResolvedValue(verified(agent(true)).inventory);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('a thrown manual connection check preserves the saved enabled preference', async () => {
  await mount(agent(true));
  mocks.verifyHarnessConnection.mockRejectedValue({ code: 'host_unresponsive', retryable: true });
  await act(async () => state.verifyConnection());
  expect(state.connectionChecks.opencode).toMatchObject({ ok: false, status: 'unavailable' });
  expect(host.textContent).toContain('Could not verify OpenCode right now');
  expect(selected.enabled).toBe(true);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(mocks.applyInventory).not.toHaveBeenCalled();
  expect(state.verifying).toBe(false);
});

test('a negative manual check reports its diagnostic without disabling an enabled agent', async () => {
  const result = verified(agent(true));
  result.check = { ...result.check, ok: false, status: 'unavailable',
    headline: 'OpenCode did not respond in time', message: 'Try the connection test again.' };
  mocks.verifyHarnessConnection.mockResolvedValue(result);
  await mount(agent(true));
  await act(async () => state.verifyConnection());
  expect(state.connectionChecks.opencode).toEqual(result.check);
  expect(selected.enabled).toBe(true);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(mocks.applyInventory).toHaveBeenCalledExactlyOnceWith(result.inventory.items);
});

test('a failed enablement save preserves the successful check and verified inventory', async () => {
  const result = verified({ ...agent(), version: '2.3.1' });
  mocks.verifyHarnessConnection.mockResolvedValue(result);
  mocks.setHarnessEnabled.mockRejectedValue(new Error('preference save failed'));
  await mount();
  await act(async () => state.updateEnablement(true));
  expect.soft(state.connectionChecks.opencode).toEqual(result.check);
  expect.soft(mocks.applyInventory).toHaveBeenCalledExactlyOnceWith(result.inventory.items);
  expect.soft(selected.version).toBe('2.3.1');
  expect.soft(error).toBe('OpenCode passed the connection test, but Exec could not confirm it was enabled. Try again.');
  expect(selected.enabled).toBe(false);
  expect(mocks.setHarnessEnabled).toHaveBeenCalledExactlyOnceWith('opencode', true);
  expect(host.textContent).not.toContain('Could not verify');
  expect(state.savingEnablement).toBe(false);
});

test('Enable does not save the preference before a successful live check', async () => {
  const checking = deferred<HarnessVerifyConnectionResult>();
  mocks.verifyHarnessConnection.mockReturnValue(checking.promise);
  await mount();
  let flight!: Promise<void>;
  await act(async () => { flight = state.updateEnablement(true); });
  expect(mocks.verifyHarnessConnection).toHaveBeenCalledExactlyOnceWith('opencode', false);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(selected.enabled).toBe(false);
  expect(state.savingEnablement).toBe(true);
  await act(async () => { checking.resolve(verified()); await flight; });
  expect(mocks.setHarnessEnabled).toHaveBeenCalledExactlyOnceWith('opencode', true);
  expect(selected.enabled).toBe(true);
  expect(state.connectionChecks.opencode?.ok).toBe(true);
});

test('a failed live check cannot enable a disabled agent', async () => {
  const result = verified();
  result.check = { ...result.check, ok: false, status: 'sign_in_required',
    headline: 'Sign in to OpenCode', message: 'Sign in before enabling OpenCode.' };
  mocks.verifyHarnessConnection.mockResolvedValue(result);
  await mount();
  await act(async () => state.updateEnablement(true));
  expect(selected.enabled).toBe(false);
  expect(state.connectionChecks.opencode).toEqual(result.check);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
});

test('a late enablement save failure cannot put another agents error on the selected agent', async () => {
  const committing = deferred<HarnessVerifyConnectionResult['inventory']>();
  mocks.setHarnessEnabled.mockReturnValue(committing.promise);
  await mount();
  let flight!: Promise<void>;
  await act(async () => { flight = state.updateEnablement(true); });
  await act(async () => selectAgent({ ...agent(true), harnessId: 'codex', displayName: 'Codex' }));
  await act(async () => { committing.reject(new Error('save failed')); await flight; });
  expect(state.connectionChecks.opencode?.ok).toBe(true);
  expect(selected.harnessId).toBe('codex');
  expect(selected.enabled).toBe(true);
  expect(error).toBeNull();
});

test('configuration changes fence a late failed enablement save and its successful check', async () => {
  const committing = deferred<HarnessVerifyConnectionResult['inventory']>();
  mocks.setHarnessEnabled.mockReturnValue(committing.promise);
  await mount();
  let flight!: Promise<void>;
  let changing!: Promise<() => void>;
  await act(async () => { flight = state.updateEnablement(true); });
  await act(async () => { changing = state.beginConfigurationChange('opencode'); });
  await act(async () => {
    committing.reject(new Error('save failed'));
    await flight;
    const finishChange = await changing;
    finishChange();
  });
  expect(state.connectionChecks.opencode).toBeUndefined();
  expect(mocks.applyInventory).not.toHaveBeenCalled();
  expect(error).toBeNull();
});
