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

  expect(debug.mock.calls).toEqual([
    ['[ui-dev] harness_open_configuration', { harnessId: 'codex', targetId: 'default' }],
    ['[ui-dev] harness_start_sign_in', { harnessId: 'codex', targetId: 'default' }],
  ]);
  expect(mocks.invokeHarness).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

test('native configuration uses harness deadlines while vendor sign-in remains direct', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({});
  mocks.invoke.mockResolvedValue(undefined);
  const api = await import('../configuration.js');

  await api.setHarnessEnabled('codex', true);
  await api.setHarnessExecutablePath('codex', 'default');
  await api.openHarnessConfiguration('codex', 'default');
  await api.setHarnessApiKey('codex', 'default');
  await api.startHarnessSignIn('codex', 'default');

  expect(mocks.invokeHarness.mock.calls).toEqual([
    ['harness_set_enabled', { harness_id: 'codex', enabled: true }],
    ['harness_set_executable_path', {
      harness_id: 'codex', target_id: 'default', executable_path: null,
    }],
    ['harness_open_configuration', { harness_id: 'codex', target_id: 'default' }],
    ['harness_set_api_key', { harness_id: 'codex', target_id: 'default', api_key: null }],
  ]);
  expect(mocks.invoke).toHaveBeenCalledWith('harness_start_sign_in', {
    harness_id: 'codex', target_id: 'default',
  });
});
