import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeHarness: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../../client.js', () => ({ invokeHarness: mocks.invokeHarness }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview preserves configuration results and mock action labels', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const api = await import('../configuration.js');

  await expect(api.setHarnessEnabled('codex', true)).resolves.toEqual({ op: 'inventory.refresh', items: [] });
  await expect(api.setHarnessExecutablePath('codex', 'default')).resolves.toEqual({ op: 'inventory.refresh', items: [] });
  await expect(api.setHarnessApiKey('codex', 'default')).resolves.toEqual({ op: 'inventory.refresh', items: [] });
  await api.openHarnessConfiguration('codex', 'default');
  await api.startHarnessSignIn('codex', 'default');
  await api.installHarness('codex');
  const previewVerify = await api.verifyHarnessConnection('codex', true);
  expect(previewVerify.check.ok).toBe(true);
  expect(previewVerify.check.status).toBe('ready');

  expect(debug.mock.calls).toEqual([
    ['[ui-dev] command skipped in browser preview', { command: 'harness_open_configuration' }],
    ['[ui-dev] command skipped in browser preview', { command: 'harness_start_sign_in' }],
    ['[ui-dev] command skipped in browser preview', { command: 'harness_install_agent' }],
  ]);
  expect(mocks.invokeHarness).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

test('native configuration and finite sign-in launch use harness deadlines', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({});
  mocks.invoke.mockResolvedValue(undefined);
  const api = await import('../configuration.js');

  await api.setHarnessEnabled('codex', true);
  await api.setHarnessExecutablePath('codex', 'default');
  await api.openHarnessConfiguration('codex', 'default');
  await api.setHarnessApiKey('codex', 'default');
  await api.startHarnessSignIn('codex', 'default');
  await api.installHarness('codex');
  await api.verifyHarnessConnection('codex', true);

  expect(mocks.invokeHarness.mock.calls).toEqual([
    ['harness_set_enabled', { harness_id: 'codex', enabled: true }],
    ['harness_set_executable_path', {
      harness_id: 'codex', target_id: 'default', executable_path: null,
    }],
    ['harness_open_configuration', { harness_id: 'codex', target_id: 'default' }],
    ['harness_set_api_key', { harness_id: 'codex', target_id: 'default', api_key: null }],
    ['harness_start_sign_in', { harness_id: 'codex', target_id: 'default' }],
    ['harness_install_agent', { harness_id: 'codex' }],
    ['harness_verify_connection', { harness_id: 'codex', enable_on_success: true }],
  ]);
  expect(mocks.invoke).not.toHaveBeenCalled();
});
