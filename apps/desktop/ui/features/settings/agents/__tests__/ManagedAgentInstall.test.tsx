import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { useManagedAgentSettings, type ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';
import { ManagedAgentSettingsDetail } from '../components/ManagedAgentSettingsDetail.js';
import type { HarnessVerifyConnectionResult } from '../../../../platform/tauri/harness/configuration.js';

const mocks = vi.hoisted(() => ({
  getHarnessInventory: vi.fn(), installHarness: vi.fn(), setHarnessEnabled: vi.fn(),
  openExternalUrl: vi.fn(), verifyHarnessConnection: vi.fn(),
}));
vi.mock('../../../../platform/tauri/harness/catalog.js', () => ({ getHarnessInventory: mocks.getHarnessInventory }));
vi.mock('../../../../platform/tauri/harness/configuration.js', () => ({
  HARNESS_INSTALL_UNAVAILABLE: 'harness_install_unavailable',
  installHarness: mocks.installHarness,
  setHarnessEnabled: mocks.setHarnessEnabled,
  verifyHarnessConnection: mocks.verifyHarnessConnection,
}));
vi.mock('../../../../platform/tauri/window.js', () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock('../../../agents/public.js', () => ({
  HarnessIcon: () => <span />, resetReadyHarnesses: vi.fn(),
}));

const INSTALL_URL = 'https://vendor.example/install';

function agent(installed: boolean): HarnessInventoryItem {
  return {
    harnessId: 'codex', displayName: 'Codex', enabled: false, detected: installed,
    readiness: installed ? 'ready' : 'not_installed', installationUrl: INSTALL_URL,
    tier: 'A', adapterVersion: '1', models: [], configuration: [],
    capabilities: {
      authentication: 'native_cli', modelSelection: 'new_session', commandDiscovery: 'dynamic',
      approvals: 'native_interactive', questions: false, interrupt: true, persistentSessions: true,
      pluginsOrExtensions: true, executableCommands: true,
      terminalAssistantContract: 'required', nativeReconciliation: 'full',
    },
  };
}
const answer = (installed: boolean) => ({ op: 'inventory.refresh' as const, items: [agent(installed)] });
const verification = (ok: boolean): HarnessVerifyConnectionResult => ({
  check: { harnessId: 'codex', status: ok ? 'ready' : 'sign_in_required', ok,
    headline: ok ? 'Connected and ready' : 'Needs sign-in', message: 'Connection test result.',
    latencyMs: 1, checkedAtMs: Date.now() },
  inventory: answer(true),
});

let state: ManagedAgentSettings;
let root: Root;
let host: HTMLDivElement;
function Host() {
  state = useManagedAgentSettings();
  return state.selected ? <ManagedAgentSettingsDetail agent={state.selected} state={state} /> : null;
}
const clickInstall = () => act(async () => {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === 'Install');
  button?.click();
});
const returnToExec = () => act(async () => { window.dispatchEvent(new Event('focus')); });
const checkAgain = () => act(async () => {
  [...host.querySelectorAll('button')].find(item => item.textContent === 'Check again')?.click();
});

beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mocks.getHarnessInventory.mockResolvedValue(answer(false));
  mocks.installHarness.mockResolvedValue(undefined);
  mocks.verifyHarnessConnection.mockResolvedValue(verification(true));
  mocks.setHarnessEnabled.mockResolvedValue({ ...answer(true), items: [{ ...agent(true), enabled: true }] });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Host />));
  await act(async () => state.selectAgent('codex'));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('Install starts the vendor install and shows progress without enabling the agent', async () => {
  await clickInstall();
  expect(mocks.installHarness).toHaveBeenCalledExactlyOnceWith('codex');
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Installing the latest Codex');
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});

test('returning to Exec after the install finds the agent, clears progress, and leaves it off', async () => {
  await clickInstall();
  mocks.getHarnessInventory.mockResolvedValue(answer(true));
  await returnToExec();
  expect(host.textContent).not.toContain('Installing the latest');
  expect(state.selected?.detected).toBe(true);
  expect(state.selected?.enabled).toBe(false);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(mocks.verifyHarnessConnection).not.toHaveBeenCalled();
});

test('returning before the install finished keeps waiting', async () => {
  await clickInstall();
  await returnToExec();
  expect(host.textContent).toContain('Installing the latest Codex');
  expect(state.selected?.detected).toBe(false);
});

test('Stop checking stops waiting and window focus re-reads the agent', async () => {
  await clickInstall();
  const calls = mocks.getHarnessInventory.mock.calls.length;
  await returnToExec();
  expect(mocks.getHarnessInventory.mock.calls.length).toBe(calls + 1);
  await act(async () => state.dismissInstall());
  expect(host.textContent).not.toContain('Installing the latest');
});

test('an agent Exec cannot install itself falls back to the vendor install page', async () => {
  mocks.installHarness.mockRejectedValue({ code: 'harness_install_unavailable', message: 'x', retryable: false });
  await clickInstall();
  expect(mocks.openExternalUrl).toHaveBeenCalledExactlyOnceWith(INSTALL_URL);
  expect(host.textContent).not.toContain('Installing the latest');
});

test('any other failure is reported and leaves nothing waiting', async () => {
  mocks.installHarness.mockRejectedValue({ code: 'harness_install_launch_failed', message: 'x', retryable: true });
  await clickInstall();
  expect(state.error).toBe('Could not start the install. Try again.');
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
  expect(state.installingHarness).toBeNull();
});

test('two install requests in the same render launch only once', async () => {
  await act(async () => { await Promise.all([state.installAgent(), state.installAgent()]); });
  expect(mocks.installHarness).toHaveBeenCalledTimes(1);
});

test('a failed vendor page open is reported without an unhandled rejection', async () => {
  mocks.installHarness.mockRejectedValue({ code: 'harness_install_unavailable' });
  mocks.openExternalUrl.mockRejectedValue(new Error('browser unavailable'));
  await clickInstall();
  expect(state.error).toBe('Could not open the installation guide. Try again.');
  expect(state.installingHarness).toBeNull();
});

test('a failed focus discovery leaves a retryable error and keeps checking available', async () => {
  await clickInstall();
  mocks.getHarnessInventory.mockRejectedValue(new Error('inventory unavailable'));
  await returnToExec();
  expect(state.error).toBe('Could not check the installation. Try Check again.');
  expect(state.installingHarness).toBe('codex');
});

test('a late install failure does not appear on another agent', async () => {
  let fail!: (reason: unknown) => void;
  mocks.installHarness.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { fail = reject; }));
  let installing!: Promise<void>;
  await act(async () => { installing = state.installAgent(); });
  await act(async () => state.selectAgent(null));
  await act(async () => { fail(new Error('Terminal unavailable')); await installing; });
  expect(state.error).toBeNull();
});

test('installation instructions fit vendor installers and dismissal does not promise cancellation', async () => {
  await clickInstall();
  expect(host.textContent).toContain('Follow installation in Terminal');
  expect(host.textContent).not.toContain('needs Node.js and npm');
  expect([...host.querySelectorAll('button')].map(button => button.textContent)).toContain('Stop checking');
});

test('a check dismissed before completion cannot publish stale inventory', async () => {
  await clickInstall();
  let finish!: (value: ReturnType<typeof answer>) => void;
  mocks.getHarnessInventory.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await returnToExec();
  await act(async () => state.dismissInstall());
  await act(async () => finish(answer(true)));
  expect(state.selected?.detected).toBe(false);
  expect(state.installingHarness).toBeNull();
});

test('a launch completed after unmount cannot open a fallback browser', async () => {
  let fail!: (reason: unknown) => void;
  mocks.installHarness.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { fail = reject; }));
  let installing!: Promise<void>;
  await act(async () => { installing = state.installAgent(); });
  await act(async () => root.render(null));
  await act(async () => { fail({ code: 'harness_install_unavailable' }); await installing; });
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});

test('repeated focus events share one pending discovery request', async () => {
  await clickInstall();
  let finish!: (value: ReturnType<typeof answer>) => void;
  mocks.getHarnessInventory.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const calls = mocks.getHarnessInventory.mock.calls.length;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
  });
  expect(mocks.getHarnessInventory.mock.calls.length).toBe(calls + 1);
  await act(async () => finish(answer(false)));
});

test.each([
  ['harness_install_start_unconfirmed', 'Could not confirm the installer started. Check Terminal before trying again.'],
  ['harness_install_download_failed', 'Could not download the vendor installer. Check your connection and try again.'],
  ['harness_install_busy', 'Another agent install is opening. Try again shortly.'],
  ['harness_install_terminal_denied', 'Allow Exec to control Terminal in System Settings > Privacy & Security > Automation, then try again.'],
])('shows recovery steps for %s', async (code, message) => {
  mocks.installHarness.mockRejectedValue({ code, message: 'Raw private native diagnostics' });
  await clickInstall();
  expect(state.error).toBe(message);
  expect(host.textContent).not.toContain('Raw private native diagnostics');
});

test('Check again runs the same live test as Enable and commits enablement only after it passes', async () => {
  await clickInstall();
  let finish!: (value: HarnessVerifyConnectionResult) => void;
  mocks.verifyHarnessConnection.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await checkAgain();
  expect(mocks.verifyHarnessConnection).toHaveBeenCalledExactlyOnceWith('codex', false);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(state.savingEnablement).toBe(true);
  const checking = [...host.querySelectorAll('button')].find(item => item.textContent?.includes('Testing connection'));
  expect(checking?.disabled).toBe(true);
  expect([...host.querySelectorAll('button')].find(item => item.textContent === 'Stop checking')?.disabled).toBe(true);
  await act(async () => finish(verification(true)));
  expect(mocks.setHarnessEnabled).toHaveBeenCalledExactlyOnceWith('codex', true);
  expect(state.selected?.enabled).toBe(true);
  expect(state.connectionChecks.codex?.ok).toBe(true);
  expect(state.installingHarness).toBeNull();
});

test.each(['sign_in_required', 'billing_required'] as const)('Check again leaves the agent disabled when the live test reports %s', async status => {
  await clickInstall();
  const result = verification(false);
  result.check.status = status;
  mocks.verifyHarnessConnection.mockResolvedValueOnce(result);
  await checkAgain();
  expect(mocks.verifyHarnessConnection).toHaveBeenCalledExactlyOnceWith('codex', false);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(state.selected?.enabled).toBe(false);
  expect(state.connectionChecks.codex?.status).toBe(status);
});

test('Check again never enables on an unavailable live test and suppresses duplicate verification', async () => {
  await clickInstall();
  let fail!: (reason: unknown) => void;
  mocks.verifyHarnessConnection.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
  await act(async () => { state.recheckInstall(); state.recheckInstall(); });
  expect(mocks.verifyHarnessConnection).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error('connection unavailable')));
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(state.selected?.enabled).toBe(false);
  expect(state.connectionChecks.codex?.status).toBe('unavailable');
});

test('a failed manual test explains why an already-enabled agent still has Disable', async () => {
  const enabled = { ...agent(true), enabled: true };
  mocks.getHarnessInventory.mockResolvedValue({ ...answer(true), items: [enabled] });
  await act(async () => state.refresh());
  const failed = verification(false);
  failed.inventory.items = [enabled];
  mocks.verifyHarnessConnection.mockResolvedValueOnce(failed);
  await act(async () => state.verifyConnection());
  expect(state.selected?.enabled).toBe(true);
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
  expect(host.textContent).toContain('This agent is still enabled in your preferences. Fix the connection and test again, or disable it above.');
});

test('Check again cannot start enablement when this agent has no pending installation', async () => {
  await act(async () => state.recheckInstall());
  expect(mocks.verifyHarnessConnection).not.toHaveBeenCalled();
  expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
});
