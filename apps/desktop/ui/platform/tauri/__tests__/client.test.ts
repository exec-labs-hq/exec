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
