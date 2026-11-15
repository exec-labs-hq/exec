import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('each command uses its exact wire name and snake_case arguments', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const grant = await import('../screen-grant.js');
  await grant.screenGrantBegin('c1', 'lease-1');
  await grant.screenGrantEnd('c1', 'lease-1');
  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['screen_grant_begin', { conversation_id: 'c1', lease_id: 'lease-1' }],
    ['screen_grant_end', { conversation_id: 'c1', lease_id: 'lease-1' }],
  ]);
});

test('in a browser preview there is no shell to ask, so nothing is invoked', async () => {
  const grant = await import('../screen-grant.js');
  await expect(grant.screenGrantBegin('c1', 'lease-1')).resolves.toBeUndefined();
  await expect(grant.screenGrantEnd('c1', 'lease-1')).resolves.toBeUndefined();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});
