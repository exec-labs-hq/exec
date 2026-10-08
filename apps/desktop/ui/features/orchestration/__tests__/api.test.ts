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

test('orchestration snapshot provider uses the feature API and typed listener seam', () => {
  const source = readFileSync('ui/features/orchestration/runtime/useOrchestration.tsx', 'utf8');

  expect(source).toContain("from '../api.js'");
  expect(source).toContain("from '../model/contracts.js'");
  expect(source).toContain("from '../../../platform/tauri/events.js'");
  expect(source).toContain("on('exec://orchestration-changed'");
  expect(source).toContain('if (current !== generation.current) return');
  expect(source).toContain('keep the last snapshot');
  expect(source).toContain('CLOCK_INTERVAL_MS = 30_000');
  expect(source).toContain('void listener.then((off) => off());');
});

test('orchestration settings group uses the feature API without changing its update lifecycle', () => {
  const source = readFileSync('ui/features/settings/orchestration/OrchestrationSettingsGroup.tsx', 'utf8');

  expect(source).toContain("from '../../orchestration/public.js'");
  expect(source).toContain("from '../primitives/public.js'");
  expect(source).toContain('let live = true');
  expect(source).toContain('if (live) setSettings(value)');
  expect(source).toContain('live = false');
  expect(source).toContain('setSettings(next)');
  expect(source).toContain("setError('That change could not be saved.')");
  expect(source).not.toContain('console/');
});

test('Worker Roles retains its final orchestration owners while Skills owns its final screen', () => {
  const roles = [
    readFileSync('ui/features/settings/agents/roles/WorkerRolesSettingsGroup.tsx', 'utf8'),
    readFileSync('ui/features/settings/agents/roles/CandidateList.tsx', 'utf8'),
  ].join('\n');
  const skills = [
    readFileSync('ui/features/settings/skills/SkillsSettingsPage.tsx', 'utf8'),
    readFileSync('ui/features/settings/skills/components/UserSkills.tsx', 'utf8'),
    readFileSync('ui/features/settings/skills/runtime/useSkillFiles.ts', 'utf8'),
  ].join('\n');

  expect(roles).toContain("from '../../../orchestration/public.js'");
  expect(roles).toContain("from '../../../../platform/tauri/harness/catalog.js'");
  expect(roles).toContain('orchestrationListSkills()');
  expect(roles).not.toContain('console/');
  expect(skills).toContain("from '../../orchestration/public.js'");
  for (const action of [
    'orchestrationListSkills',
    'orchestrationSkillStatus',
    'orchestrationInstallSkills',
    'orchestrationSaveSkill',
    'orchestrationDeleteSkill',
    'orchestrationPublishSkill',
    'orchestrationListSkillFiles',
    'orchestrationReadSkillFile',
  ]) expect(skills).toContain(action);
  expect(skills).not.toContain('console/');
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
