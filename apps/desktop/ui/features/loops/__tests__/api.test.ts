import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('schedule definitions are loaded from the owner-scoped Goal operation', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue([{
    goalId: 'goal_1', repositoryId: 'repository_1', repositoryName: 'Exec',
    title: 'Dependency drift', objective: 'Inspect dependencies.',
    schedule: { localTime: '09:00', weekdays: 31, timezone: 'UTC' },
    state: 'enabled', maxRunSeconds: 3600, nextDueAtMs: null, version: 2,
  }]);
  const api = await import('../api.js');

  await expect(api.goalScheduleList()).resolves.toEqual([{
    id: 'goal_1', projectId: 'repository_1', projectName: 'Exec',
    name: 'Dependency drift', objective: 'Inspect dependencies.',
    schedule: { localTime: '09:00', weekdays: 31, timezone: 'UTC' },
    state: 'enabled', maxRunSeconds: 3600, nextDueAtMs: null, version: 2,
  }]);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('goal_schedule_list', {});
});

test('schedule mutations retain the bounded Goal schedule contract', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');
  const definition = {
    repositoryId: 'repository_1',
    title: 'Release notes',
    objective: 'Write release notes.',
    schedule: { localTime: '09:30', weekdays: 31, timezone: 'UTC' },
    maxRunSeconds: 3600,
  };

  await api.goalScheduleCreate(definition);
  await api.goalScheduleUpdate('goal_1', 2, definition, 'paused');
  await api.goalScheduleArchive('goal_1', 2);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['goal_set_schedule', {
      action: 'create', repository_id: 'repository_1', title: 'Release notes',
      objective: 'Write release notes.', schedule: definition.schedule, max_run_seconds: 3600,
    }],
    ['goal_set_schedule', {
      action: 'update', goal_id: 'goal_1', expected_version: 2, title: 'Release notes',
      objective: 'Write release notes.', schedule: definition.schedule, state: 'paused', max_run_seconds: 3600,
    }],
    ['goal_archive', { goal_id: 'goal_1', expected_version: 2 }],
  ]);
});
