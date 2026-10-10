import { afterEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { RoleInput } from '../model/contracts.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves empty orchestration snapshots', async () => {
  const api = await import('../api.js');

  await expect(api.orchestrationGetThread('thread_1')).resolves.toBeNull();
  await expect(api.orchestrationListActive()).resolves.toEqual([]);
  await expect(api.orchestrationThreadAgents()).resolves.toEqual([]);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native orchestration snapshot API preserves command literals and wire payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');

  await api.orchestrationGetThread('thread_1');
  await api.orchestrationListActive();
  await api.orchestrationThreadAgents();

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['orchestration_get_thread', { thread_id: 'thread_1' }],
    ['orchestration_list_active'],
    ['orchestration_thread_agents'],
  ]);
});

test('orchestration settings API preserves finite commands and the settings payload', async () => {
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api/settings.js');
  const settings = {
    maxActiveWorkers: 4,
    maxActiveMutationWorkers: 1,
    openTabsInBackground: true,
    delegationEnabled: true,
  };

  await api.orchestrationGetSettings();
  await api.orchestrationUpdateSettings(settings);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['orchestration_get_settings'],
    ['orchestration_update_settings', { settings }],
  ]);
});

test('stop preview and stop scope use version-fenced durable lifecycle commands', async () => {
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api/workers.js');

  await api.orchestrationStopPreview('worker_1');
  await api.orchestrationStopScope('worker_1', 'tree-v1');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['orchestration_stop_preview', { worker_id: 'worker_1' }],
    ['orchestration_stop_scope', { worker_id: 'worker_1', tree_version: 'tree-v1' }],
  ]);
});

test('orchestration role catalog API preserves finite commands and wire payloads', async () => {
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api/roles.js');
  const role = {
    id: null,
    name: 'Reviewer',
    summary: 'Review changes.',
    instructions: 'Read the diff.',
    mutationCapability: 'read_only',
    plannerCapability: false,
    skillId: null,
    candidates: [{ interfaceMode: 'managed', harnessId: 'codex', modelId: 'gpt-5', modelEffort: 'medium' }],
  } satisfies RoleInput;

  await api.orchestrationBuiltinRoles();
  await api.orchestrationListRoles();
  await api.orchestrationKnownModels('codex');
  await api.orchestrationWorkerModels('codex');
  await api.orchestrationSaveRole(role);
  await api.orchestrationDeleteRole('role_1');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['orchestration_builtin_roles'],
    ['orchestration_list_roles'],
    ['orchestration_known_models', { harness_id: 'codex' }],
    ['orchestration_worker_models', { harness_id: 'codex' }],
    ['orchestration_save_role', { role }],
    ['orchestration_delete_role', { role_id: 'role_1' }],
  ]);
});

test('orchestration context bar uses only feature APIs for its state-changing actions', () => {
  const source = readFileSync('ui/features/orchestration/components/OrchestrationContextBarHost.tsx', 'utf8');

  expect(source).toContain("from '../api/runs.js'");
  expect(source).toContain("from '../model/contracts.js'");
  expect(source).toContain('orchestrationAcknowledgeRun(run.runId, run.threadId)');
  expect(source).toContain("from '../runtime/useStopConfirmation.js'");
  expect(source).toContain('onRequestStop={() => { void stop.requestStop(stopTarget); }}');
  expect(source).not.toContain('orchestrationStopWorker');
});
