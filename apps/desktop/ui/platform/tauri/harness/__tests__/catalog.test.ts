import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeHarness: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeHarness: mocks.invokeHarness }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview keeps inventory and model catalog shapes without host calls', async () => {
  const api = await import('../catalog.js');

  await expect(api.getHarnessInventory()).resolves.toEqual({ op: 'inventory.refresh', items: [] });
  await expect(api.getHarnessInventory('codex')).resolves.toEqual({ op: 'inventory.refresh', items: [] });
  await expect(api.getHarnessModels('thread_1', 'codex')).resolves.toEqual({
    op: 'models.list', harnessId: 'codex', models: [],
  });
  await expect(api.getPlanHarnessModels('plan_1', 'repository_1', 'codex')).resolves.toEqual({
    op: 'models.list', harnessId: 'codex', models: [],
  });
  expect(mocks.invokeHarness).not.toHaveBeenCalled();
});

test('native catalog calls retain host deadlines and snake_case payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeHarness.mockResolvedValue({});
  const api = await import('../catalog.js');

  await api.getHarnessInventory();
  await api.getHarnessInventory('codex');
  await api.getHarnessModels('thread_1', 'codex');
  await api.getPlanHarnessModels('plan_1', 'repository_1', 'codex');

  expect(mocks.invokeHarness.mock.calls).toEqual([
    ['harness_inventory', undefined],
    ['harness_inventory', { harness_id: 'codex' }],
    ['harness_models', { thread_id: 'thread_1', harness_id: 'codex' }],
    ['plan_harness_models', {
      plan_id: 'plan_1',
      repository_id: 'repository_1',
      harness_id: 'codex',
    }],
  ]);
});
