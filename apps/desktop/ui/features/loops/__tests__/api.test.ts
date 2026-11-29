import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('schedule definitions are loaded from the owner-scoped Loop operation', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue([{
    loopId: 'loop_1', repositoryId: 'repository_1', repositoryName: 'Exec',
    name: 'Dependency drift', goal: 'Inspect dependencies.',
    schedule: { times: ['09:00'], weekdays: 31, timezone: 'UTC' },
    state: 'enabled', timeLimitSeconds: 3600, nextDueAtMs: null, version: 2,
  }]);
  const api = await import('../api.js');

  await expect(api.loopList()).resolves.toEqual([{
    id: 'loop_1', projectId: 'repository_1', projectName: 'Exec',
    name: 'Dependency drift', goal: 'Inspect dependencies.',
    schedule: { times: ['09:00'], weekdays: 31, timezone: 'UTC' },
    state: 'enabled', timeLimitSeconds: 3600, nextDueAtMs: null, version: 2,
  }]);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('loop_list', {});
});

test('schedule mutations retain the bounded Loop contract', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({}).mockResolvedValueOnce({ id: 'loop_1' }).mockResolvedValueOnce({ loopId: 'loop_2' });
  const api = await import('../api.js');
  const definition = {
    repositoryId: 'repository_1',
    name: 'Release notes',
    goal: 'Write release notes.',
    schedule: { times: ['09:30'], weekdays: 31, timezone: 'UTC' },
    timeLimitSeconds: 3600,
  };

  await expect(api.loopCreate(definition)).resolves.toEqual({ id: 'loop_1' });
  await expect(api.loopCreate(definition)).resolves.toEqual({ id: 'loop_2' });
  await api.loopUpdate('loop_1', 2, definition, 'paused');
  await api.loopArchive('loop_1', 2);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['loop_save', {
      action: 'create', repository_id: 'repository_1', name: 'Release notes',
      goal: 'Write release notes.', schedule: definition.schedule, time_limit_seconds: 3600,
    }],
    ['loop_save', {
      action: 'create', repository_id: 'repository_1', name: 'Release notes',
      goal: 'Write release notes.', schedule: definition.schedule, time_limit_seconds: 3600,
    }],
    ['loop_save', {
      action: 'update', loop_id: 'loop_1', expected_version: 2, name: 'Release notes',
      goal: 'Write release notes.', schedule: definition.schedule, state: 'paused', time_limit_seconds: 3600,
    }],
    ['loop_archive', { loop_id: 'loop_1', expected_version: 2 }],
  ]);
});
