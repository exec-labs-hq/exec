import { afterEach, expect, test, vi } from 'vitest';
import type { LoopDefinitionInput } from '../model/contracts.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves fixture state, cursor continuation, diagnostics, and cloud error', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  const api = await import('../api.js');

  const loops = await api.loopList();
  expect(loops.map((loop) => ({ id: loop.id, state: loop.state, status: loop.latestRun?.status ?? null }))).toEqual([
    { id: 'loop_dev_1', state: 'enabled', status: 'ready' },
    { id: 'loop_dev_2', state: 'enabled', status: 'queued' },
    { id: 'loop_dev_3', state: 'enabled', status: 'blocked' },
    { id: 'loop_dev_4', state: 'paused', status: null },
  ]);
  await expect(api.loopRunList('loop_dev_1')).resolves.toEqual([loops[0]!.latestRun]);
  await expect(api.loopRunList('loop_dev_1', 25, { createdAtMs: 4, id: 'run_1' })).resolves.toEqual([]);
  await expect(api.loopAttentionAcknowledge('run_1')).resolves.toBeUndefined();
  await expect(api.loopDiagnostics()).resolves.toEqual({
    subsystems: [],
    waitingDepth: 0,
    executingDepth: 0,
    projectsAtCapacity: 0,
    oldestWaitingAgeMs: null,
    outboxDepth: 0,
  });
  await expect(api.loopWorkspaceList()).resolves.toEqual([]);
  await expect(api.cloudLoopList('org_1')).rejects.toEqual({
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  });
  await expect(api.cloudLoopRuns('org_1', 'loop_1')).rejects.toMatchObject({ code: 'cloud_unavailable' });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native Loop API preserves every command literal and protocol payload', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');
  const definition = {
    projectId: 'repository_1',
    name: 'Release notes',
    objective: 'Write release notes.',
    type: 'scheduled',
    schedule: { localTime: '09:30', weekdays: 31, timezone: 'UTC' },
    maxRunSeconds: 3600,
  } satisfies LoopDefinitionInput;

  await api.loopList();
  await api.loopGet('loop_1');
  await api.loopCreate(definition);
  await api.loopUpdate('loop_1', 2, definition);
  await api.loopDelete('loop_1', 2);
  await api.loopRunList('loop_1');
  await api.loopRunList('loop_1', 25, { createdAtMs: 10, id: 'run_1' });
  await api.loopRunStart('loop_1', 'request_1');
  await api.loopRunStop('run_1', 3);
  await api.loopRunRetry('run_1', 3);
  await api.loopSyncRetry('run', 'run_1');
  await api.loopRunLocation('run_1');
  await api.loopRunReport('repository_1', 'loop_1', 'run_1');
  await api.loopAttentionAcknowledge('run_1');
  await api.loopDiagnostics();
  await api.loopWorkspaceList();
  await api.cloudLoopList('org_1');
  await api.cloudLoopRuns('org_1', 'loop_1');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['exec_list_loops'],
    ['exec_get_loop', { loop_id: 'loop_1' }],
    ['exec_create_loop', { definition }],
    ['exec_update_loop', { loop_id: 'loop_1', expected_version: 2, definition, state: null }],
    ['exec_delete_loop', { loop_id: 'loop_1', expected_version: 2 }],
    ['exec_list_loop_runs', {
      loop_id: 'loop_1', limit: null, after_created_at_ms: null, after_run_id: null,
    }],
    ['exec_list_loop_runs', {
      loop_id: 'loop_1', limit: 25, after_created_at_ms: 10, after_run_id: 'run_1',
    }],
    ['exec_start_loop_run', { loop_id: 'loop_1', request_id: 'request_1' }],
    ['exec_stop_loop_run', { run_id: 'run_1', expected_version: 3 }],
    ['exec_retry_loop_run', { run_id: 'run_1', expected_version: 3 }],
    ['exec_retry_loop_sync', { target: 'run', target_id: 'run_1' }],
    ['exec_open_loop_run', { run_id: 'run_1' }],
    ['exec_read_loop_run_report', { project_id: 'repository_1', loop_id: 'loop_1', run_id: 'run_1' }],
    ['exec_acknowledge_loop_attention', { run_id: 'run_1' }],
    ['exec_loop_diagnostics'],
    ['exec_list_loop_workspaces'],
    ['cloud_loop_list', { organization_id: 'org_1', project_id: null, cursor: null, limit: null }],
    ['cloud_loop_runs', { organization_id: 'org_1', loop_id: 'loop_1', cursor: null, limit: null }],
  ]);
});
