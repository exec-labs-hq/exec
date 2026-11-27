import { afterEach, expect, test, vi } from 'vitest';
import { EVENTS } from '../event-contract.js';

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: mocks.emit }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('a missed finite-call deadline publishes the existing health recovery event', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.invoke.mockReturnValue(new Promise(() => {}));
  mocks.emit.mockResolvedValue(undefined);

  const { FINITE_COMMAND_TIMEOUT_MS, invokeFinite } = await import('../client.js');
  const pending = invokeFinite('read_dir', { path: '/workspace' });
  const rejection = expect(pending).rejects.toMatchObject({
    code: 'host_unresponsive',
    retryable: true,
  });

  await vi.advanceTimersByTimeAsync(FINITE_COMMAND_TIMEOUT_MS);

  await rejection;
  expect(mocks.emit).toHaveBeenCalledWith(EVENTS.serviceHealth, {
    service: 'core',
    state: 'unavailable',
    message: 'Exec stopped responding.',
    retryable: true,
  });
});

test('a missed finite-call deadline is counted as an IPC timeout, without naming the command', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.invoke.mockReturnValue(new Promise(() => {}));
  mocks.emit.mockResolvedValue(undefined);
  const sent: unknown[] = [];
  // Imported after the module reset, so it is the same instance the client records through.
  const { setMetricTransportForTests } = await import('../../metrics/index.js');
  const restore = setMetricTransportForTests((event) => sent.push(event));

  const { FINITE_COMMAND_TIMEOUT_MS, invokeFinite } = await import('../client.js');
  const rejection = expect(invokeFinite('read_dir', { path: '/private/path' })).rejects.toMatchObject({ code: 'host_unresponsive' });
  await vi.advanceTimersByTimeAsync(FINITE_COMMAND_TIMEOUT_MS);
  await rejection;
  restore();

  expect(sent).toEqual([{ name: 'exec_app_ipc_timeouts_total', labels: {}, value: 1 }]);
});
