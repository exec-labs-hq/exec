import { afterEach, expect, test, vi } from 'vitest';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessPersistenceFailure } from '../../../../entities/harness/model/lifecycle.js';

const mocks = vi.hoisted(() => ({ listen: vi.fn() }));

vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview returns inert listener teardowns without native subscriptions', async () => {
  const api = await import('../events.js');

  await expect(api.onHarnessEvent(vi.fn())).resolves.toBeTypeOf('function');
  await expect(api.onHarnessResynchronise(vi.fn())).resolves.toBeTypeOf('function');
  await expect(api.onHarnessPersistenceFailure(vi.fn())).resolves.toBeTypeOf('function');
  await expect(api.onHarnessStorageHealth(vi.fn())).resolves.toBeTypeOf('function');
  expect(mocks.listen).not.toHaveBeenCalled();
});

test('native harness listeners preserve typed payload projection and teardown', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const handlers = new Map<string, (event: { payload: unknown }) => void>();
  const unlisten = vi.fn();
  mocks.listen.mockImplementation((event, handler) => {
    handlers.set(event, handler);
    return Promise.resolve(unlisten);
  });
  const api = await import('../events.js');
  const eventHandler = vi.fn();
  const resynchroniseHandler = vi.fn();
  const persistenceHandler = vi.fn();
  const storageHandler = vi.fn();

  await expect(api.onHarnessEvent(eventHandler)).resolves.toBe(unlisten);
  await expect(api.onHarnessResynchronise(resynchroniseHandler)).resolves.toBe(unlisten);
  await expect(api.onHarnessPersistenceFailure(persistenceHandler)).resolves.toBe(unlisten);
  await expect(api.onHarnessStorageHealth(storageHandler)).resolves.toBe(unlisten);

  const envelope = {} as HarnessEventEnvelope;
  const failure: HarnessPersistenceFailure = {
    conversationId: 'conversation_1', execTurnId: null, category: 'write_failed', scope: 'session',
  };
  handlers.get('harness:event')!({ payload: envelope });
  handlers.get('harness:resynchronise')!({ payload: 'conversation_1' });
  handlers.get('harness:persistence-failure')!({ payload: failure });
  handlers.get('harness:storage-health')!({ payload: { state: 'degraded' } });

  expect(mocks.listen.mock.calls.map(([event]) => event)).toEqual([
    'harness:event',
    'harness:resynchronise',
    'harness:persistence-failure',
    'harness:storage-health',
  ]);
  expect(eventHandler).toHaveBeenCalledWith(envelope);
  expect(resynchroniseHandler).toHaveBeenCalledWith('conversation_1');
  expect(persistenceHandler).toHaveBeenCalledWith(failure);
  expect(storageHandler).toHaveBeenCalledWith('degraded');
});
