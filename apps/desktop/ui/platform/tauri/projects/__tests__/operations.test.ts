import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview cancels locally and has no remote operation state', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(123);
  const { cancelOperation, getOperation } = await import('../operations.js');

  await expect(cancelOperation('operation_1')).resolves.toMatchObject({
    id: 'operation_1',
    kind: 'clone_repository',
    state: 'cancelled',
    phase: 'cancelled',
    message: 'Cancelled.',
    startedAtMs: 123,
    lastProgressAtMs: 123,
  });
  await expect(getOperation('operation_1')).resolves.toBeNull();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native operation calls preserve snake_case operation IDs', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(null);
  const { cancelOperation, getOperation } = await import('../operations.js');

  await cancelOperation('operation_1');
  await getOperation('operation_2');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['cancel_operation', { operation_id: 'operation_1' }],
    ['get_operation', { operation_id: 'operation_2' }],
  ]);
});
