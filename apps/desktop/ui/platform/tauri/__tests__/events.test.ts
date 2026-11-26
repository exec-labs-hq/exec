import { afterEach, expect, test, vi } from 'vitest';
import { EVENTS, type ServiceHealthPayload } from '../event-contract.js';

const mocks = vi.hoisted(() => ({
  devOn: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ label: 'console' }) }));
vi.mock('../dev-bus.js', () => ({ devOn: mocks.devOn }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview subscribes through the in-memory event bus', async () => {
  const unlisten = vi.fn();
  const handler = vi.fn();
  mocks.devOn.mockReturnValue(unlisten);

  const { on } = await import('../events.js');

  await expect(on(EVENTS.serviceHealth, handler)).resolves.toBe(unlisten);
  expect(mocks.devOn).toHaveBeenCalledWith(EVENTS.serviceHealth, handler);
  expect(mocks.listen).not.toHaveBeenCalled();
});

test('native listener forwards the typed Tauri payload and teardown', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const unlisten = vi.fn();
  const handler = vi.fn();
  let listener: ((event: { payload: ServiceHealthPayload }) => void) | undefined;
  mocks.listen.mockImplementation((_event, next) => {
    listener = next as typeof listener;
    return Promise.resolve(unlisten);
  });

  const { on } = await import('../events.js');
  const payload = {
    service: 'core',
    state: 'healthy',
    message: 'Exec is ready.',
    retryable: false,
  } satisfies ServiceHealthPayload;

  await expect(on(EVENTS.serviceHealth, handler)).resolves.toBe(unlisten);
  expect(mocks.listen).toHaveBeenCalledWith(EVENTS.serviceHealth, expect.any(Function), { target: 'console' });
  listener!({ payload });
  expect(handler).toHaveBeenCalledWith(payload);
});

test('browser preview mock commands only report the action', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const { mockCommand } = await import('../runtime.js');

  await expect(mockCommand('restart_exec', { reason: 'test' })).resolves.toBeUndefined();
  expect(debug).toHaveBeenCalledWith('[ui-dev] command skipped in browser preview', { command: 'restart_exec' });
});
