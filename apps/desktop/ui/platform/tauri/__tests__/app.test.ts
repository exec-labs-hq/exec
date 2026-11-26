import { afterEach, expect, test, vi } from 'vitest';
import { EVENTS } from '../event-contract.js';

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  invokeFinite: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({ emit: mocks.emit }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains app lifecycle mock labels and health values', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const app = await import('../app.js');

  await expect(app.emitConsoleReady()).resolves.toBeUndefined();
  await expect(app.getServiceHealth()).resolves.toEqual([
    { service: 'core', state: 'healthy', message: 'Exec is ready.', retryable: false },
    { service: 'audio', state: 'healthy', message: 'Voice service is ready.', retryable: false },
  ]);
  await app.restartExec();
  await app.quitExec();
  await app.cancelConsoleClose();
  await app.restartCoreService();

  expect(debug).toHaveBeenNthCalledWith(1, '[ui-dev] command skipped in browser preview', { command: 'emitConsoleReady' });
  expect(debug).toHaveBeenNthCalledWith(2, '[ui-dev] command skipped in browser preview', { command: 'restart_exec' });
  expect(debug).toHaveBeenNthCalledWith(3, '[ui-dev] command skipped in browser preview', { command: 'quit_exec' });
  expect(debug).toHaveBeenNthCalledWith(4, '[ui-dev] command skipped in browser preview', { command: 'restart_core_service' });
  expect(mocks.emit).not.toHaveBeenCalled();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native lifecycle retains its console-ready event and finite commands', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.emit.mockResolvedValue(undefined);
  mocks.invokeFinite.mockResolvedValue([]);
  const app = await import('../app.js');

  await app.emitConsoleReady();
  await app.getServiceHealth();
  await app.restartExec();
  await app.quitExec();
  await app.cancelConsoleClose();
  await app.restartCoreService();

  expect(mocks.emit).toHaveBeenCalledWith(EVENTS.consoleReady, {});
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['get_service_health'],
    ['restart_exec'],
    ['quit_exec'],
    ['cancel_console_close'],
    ['restart_core_service'],
  ]);
});
