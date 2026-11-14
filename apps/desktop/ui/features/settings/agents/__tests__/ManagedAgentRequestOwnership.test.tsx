import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessVerifyConnectionResult } from '../../../../platform/tauri/harness/configuration.js';
import { useManagedAgentSettings, type ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';
import { ManagedAgentSettingsDetail } from '../components/ManagedAgentSettingsDetail.js';

const mocks = vi.hoisted(() => ({
  getHarnessInventory: vi.fn(), setHarnessEnabled: vi.fn(), setHarnessExecutablePath: vi.fn(),
  openHarnessConfiguration: vi.fn(), setHarnessApiKey: vi.fn(),
  startHarnessSignIn: vi.fn(), verifyHarnessConnection: vi.fn(),
}));
vi.mock('../../../../platform/tauri/harness/catalog.js', () => ({ getHarnessInventory: mocks.getHarnessInventory }));
vi.mock('../../../../platform/tauri/harness/configuration.js', () => mocks);
vi.mock('../../../agents/public.js', () => ({
  HarnessIcon: () => <span />, resetReadyHarnesses: vi.fn(),
}));

function agent(harnessId: string): HarnessInventoryItem {
  return {
    harnessId, displayName: harnessId, enabled: false, detected: true, readiness: 'ready',
    tier: 'A', version: '1', adapterVersion: '1', models: [],
    capabilities: {
      authentication: 'native_cli', modelSelection: 'new_session', commandDiscovery: 'dynamic',
      approvals: 'native_interactive', questions: false, interrupt: true, persistentSessions: true,
      pluginsOrExtensions: true, executableCommands: true,
      terminalAssistantContract: 'required', nativeReconciliation: 'full',
    },
    configuration: [
      { id: 'key', kind: 'api_key', title: 'API key', satisfied: true },
      { id: 'exe', kind: 'executable_path', title: 'Executable', satisfied: true },
    ],
  };
}
const agents = [agent('agent-a'), agent('agent-b')];
const inventory = { op: 'inventory.refresh', items: agents };
function result(id = 'agent-a', headline = 'Connected'): HarnessVerifyConnectionResult {
  return {
    check: { harnessId: id, ok: true, status: 'ready', headline,
      message: 'Ready for tasks.', latencyMs: 10, checkedAtMs: 1 },
    inventory: { op: 'inventory.refresh', items: [agent(id)] },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
let state: ManagedAgentSettings;
let root: Root;
let host: HTMLDivElement;
function Host() {
  state = useManagedAgentSettings();
  return state.selected ? <ManagedAgentSettingsDetail agent={state.selected} state={state} /> : null;
}
beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mocks.getHarnessInventory.mockResolvedValue(inventory);
  mocks.verifyHarnessConnection.mockResolvedValue(result());
  mocks.setHarnessApiKey.mockResolvedValue(inventory);
  mocks.setHarnessExecutablePath.mockResolvedValue(inventory);
  mocks.setHarnessEnabled.mockResolvedValue(inventory);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Host />));
  await act(async () => state.selectAgent('agent-a'));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test.each(['replace key', 'remove key', 'replace executable', 'system executable'])(
  'invalidates a verified result when saving %s', async mutation => {
    await act(async () => state.verifyConnection());
    expect(state.connectionChecks['agent-a']?.ok).toBe(true);
    await act(async () => { state.setApiKey('new-key'); state.setExecutablePath('/opt/new-agent'); });
    await act(async () => {
      if (mutation.includes('key')) await state.saveApiKey('key', mutation.startsWith('remove'));
      else await state.saveExecutable('exe', mutation.startsWith('system'));
    });
    expect(state.connectionChecks['agent-a']).toBeUndefined();
    expect(host.textContent).not.toContain('Verified');
  },
);

test.each(['success', 'failure'])(
  'ignores an old verification %s after credentials change', async outcome => {
    const pending = deferred<HarnessVerifyConnectionResult>();
    mocks.verifyHarnessConnection.mockReturnValueOnce(pending.promise);
    let verifying!: Promise<void>;
    await act(async () => { verifying = state.verifyConnection(true); });
    await act(async () => state.setApiKey('replacement'));
    await act(async () => state.saveApiKey('key'));
    await act(async () => {
      if (outcome === 'success') pending.resolve({ ...result(), inventory: {
        op: 'inventory.refresh', items: [{ ...agent('agent-a'), enabled: true, version: 'old-config' }],
      } });
      else pending.reject(new Error('old check failed'));
      await verifying;
    });
    expect(state.connectionChecks['agent-a']).toBeUndefined();
    expect(state.selected?.version).toBe('1');
    expect(state.selected?.enabled).toBe(false);
  },
);

test('verification and enablement progress stay with each request across agent switches', async () => {
  const first = deferred<HarnessVerifyConnectionResult>();
  const second = deferred<HarnessVerifyConnectionResult>();
  mocks.verifyHarnessConnection.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  let firstFlight!: Promise<void>;
  let secondFlight!: Promise<void>;
  await act(async () => { firstFlight = state.verifyConnection(true); });
  expect(host.textContent).toContain('Verifying agent-a before enabling');
  await act(async () => state.selectAgent('agent-b'));
  expect(state.verifying).toBe(false);
  expect(state.savingEnablement).toBe(false);
  expect(host.textContent).not.toContain('Sending test request to agent-b');
  expect(host.textContent).not.toContain('Verifying agent-b before enabling');
  const testButton = [...host.querySelectorAll('button')].find(button => button.textContent === 'Test connection');
  expect(testButton?.disabled).toBe(false);
  await act(async () => { secondFlight = state.verifyConnection(); });
  await act(async () => { first.resolve(result()); await firstFlight; });
  expect(state.verifying).toBe(true);
  expect(host.textContent).toContain('Sending test request to agent-b');
  await act(async () => { second.resolve(result('agent-b')); await secondFlight; });
  expect(state.verifying).toBe(false);
  expect(state.connectionChecks['agent-a']?.ok).toBe(true);
  expect(state.connectionChecks['agent-b']?.ok).toBe(true);
});

test('a pending disable belongs to its harness and duplicate verification is ignored', async () => {
  const disabling = deferred<typeof inventory>();
  mocks.setHarnessEnabled.mockReturnValueOnce(disabling.promise);
  let disablingFlight!: Promise<void>;
  await act(async () => { disablingFlight = state.updateEnablement(false); });
  await act(async () => state.selectAgent('agent-b'));
  expect(state.savingEnablement).toBe(false);
  const checking = deferred<HarnessVerifyConnectionResult>();
  mocks.verifyHarnessConnection.mockReturnValueOnce(checking.promise);
  let verifying!: Promise<void>;
  await act(async () => { verifying = state.verifyConnection(); void state.verifyConnection(); });
  expect(mocks.verifyHarnessConnection).toHaveBeenCalledTimes(1);
  await act(async () => { disabling.resolve(inventory); await disablingFlight; });
  expect(state.verifying).toBe(true);
  await act(async () => { checking.resolve(result('agent-b')); await verifying; });
});

test.each(['key', 'executable'])('a late successful ping cannot enable changed %s configuration', async target => {
  const ping = deferred<HarnessVerifyConnectionResult>();
  let persistedEnabled = false;
  mocks.verifyHarnessConnection.mockImplementation(async (_id, enableOnSuccess) => {
    const checked = await ping.promise;
    if (enableOnSuccess) persistedEnabled = true;
    return checked;
  });
  mocks.setHarnessEnabled.mockImplementation(async (_id, enabled) => {
    persistedEnabled = enabled;
    return inventory;
  });
  let verifying!: Promise<void>;
  await act(async () => { verifying = state.verifyConnection(true); });
  await act(async () => { state.setApiKey('changed-key'); state.setExecutablePath('/opt/changed-agent'); });
  await act(async () => {
    if (target === 'key') await state.saveApiKey('key');
    else await state.saveExecutable('exe');
  });
  // Saving must not wait for the long-running inference request.
  expect(target === 'key' ? mocks.setHarnessApiKey : mocks.setHarnessExecutablePath).toHaveBeenCalledOnce();
  await act(async () => { ping.resolve(result()); await verifying; });
  expect(persistedEnabled).toBe(false);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(state.connectionChecks['agent-a']).toBeUndefined();
});

test('configuration mutation waits only for a current short enable commit and fences its publication', async () => {
  const committing = deferred<typeof inventory>();
  const order: string[] = [];
  mocks.setHarnessEnabled.mockImplementation(() => { order.push('enable-start'); return committing.promise; });
  mocks.setHarnessApiKey.mockImplementation(async () => { order.push('save-key'); return inventory; });
  let verifying!: Promise<void>;
  await act(async () => { verifying = state.verifyConnection(true); });
  expect(mocks.verifyHarnessConnection).toHaveBeenCalledWith('agent-a', false);
  expect(mocks.setHarnessEnabled).toHaveBeenCalledWith('agent-a', true);
  await act(async () => state.setApiKey('changed-key'));
  let saving!: Promise<void>;
  await act(async () => { saving = state.saveApiKey('key'); });
  expect(mocks.setHarnessApiKey).not.toHaveBeenCalled();
  await act(async () => {
    order.push('enable-finish');
    committing.resolve({ ...inventory, items: [{ ...agent('agent-a'), enabled: true }] });
    await Promise.all([verifying, saving]);
  });
  expect(order).toEqual(['enable-start', 'enable-finish', 'save-key']);
  expect(state.connectionChecks['agent-a']).toBeUndefined();
  expect(state.selected?.enabled).toBe(false);
});

test.each([
  ['key', 'success'], ['executable', 'success'], ['key', 'failure'], ['executable', 'failure'],
])('a late %s save %s preserves the selected agent draft and error', async (target, outcome) => {
  const saving = deferred<typeof inventory>();
  if (target === 'key') mocks.setHarnessApiKey.mockReturnValueOnce(saving.promise);
  else mocks.setHarnessExecutablePath.mockReturnValueOnce(saving.promise);
  await act(async () => { state.setApiKey('agent-a-key'); state.setExecutablePath('/opt/agent-a'); });
  let firstFlight!: Promise<void>;
  await act(async () => {
    firstFlight = target === 'key' ? state.saveApiKey('key') : state.saveExecutable('exe');
  });
  await act(async () => state.selectAgent('agent-b'));
  await act(async () => {
    if (target === 'key') { state.toggleApiKey('key'); state.setApiKey('agent-b-draft'); }
    else { state.toggleExecutable('exe'); state.setExecutablePath('/opt/agent-b-draft'); }
  });
  await act(async () => {
    if (target === 'key') await state.saveExecutable('exe');
    else await state.saveApiKey('key');
  });
  const selectedError = state.error;
  expect(selectedError).toBeTruthy();
  await act(async () => {
    if (outcome === 'success') saving.resolve(inventory);
    else saving.reject(new Error('agent-a save failed'));
    await firstFlight;
  });
  expect(target === 'key' ? state.apiKey : state.executablePath)
    .toBe(target === 'key' ? 'agent-b-draft' : '/opt/agent-b-draft');
  expect(target === 'key' ? state.editingApiKey : state.editingExecutable)
    .toBe(target === 'key' ? 'key' : 'exe');
  expect(state.error).toBe(selectedError);
});

test('out-of-order sign-in completion cannot replace the selected agent sign-in panel', async () => {
  const first = deferred<void>();
  const second = deferred<void>();
  mocks.startHarnessSignIn.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  let firstFlight!: Promise<void>;
  let secondFlight!: Promise<void>;
  await act(async () => { firstFlight = state.startSignIn('sign_in'); });
  await act(async () => state.selectAgent('agent-b'));
  await act(async () => { secondFlight = state.startSignIn('sign_in'); });
  await act(async () => { second.resolve(); await secondFlight; });
  expect(state.signingInHarness).toBe('agent-b');
  await act(async () => { first.resolve(); await firstFlight; });
  expect(state.signingInHarness).toBe('agent-b');
});
