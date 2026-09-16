import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('native plan disk and projector APIs preserve command literals and snake-case payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const disk = await import('../api/disk.js');
  const worktrees = await import('../api/worktrees.js');
  const projector = await import('../api/projector.js');

  await disk.execReadPlan('plan_1');
  await disk.execWritePlan('plan_1', '# Plan', 'digest_1');
  await disk.execWritePlanNotes('plan', '/worktree', '# Notes');
  await disk.execMaterializePlanImplementationSnapshot('plan_1', 'plan', 'revision_1', '/worktree', '# Plan');
  await worktrees.execBindPlanWorktree('plan_1', 'thread_1', '/worktree');
  await worktrees.execClaimPlanImplementationWorktree('plan_1', 'thread_1', 'revision_1');
  await worktrees.execGetPlanImplementationWorktree('plan_1');
  await worktrees.execPlanBaseDrift('plan_1');
  await worktrees.execReleaseUnusablePlanImplementationWorktree('plan_1');
  await worktrees.execListPlanWorktreeBindings();
  await worktrees.execScanWorktreePlans();
  await worktrees.execRecoverPlanWorktreeBindings();
  await worktrees.execPlanContentDrift('plan', '/worktree');
  await worktrees.execPlanGitPropagation('plan', '/worktree');
  await projector.execPrepareAIReview('plan', 'run_1', '/worktree');
  await projector.execIngestAIReview('org_1', 'plan_1', 'plan', 'run_1', '/worktree', 'codex', 'model_1', 'revision_1', 'digest_1');
  await projector.execReadAIProposal('plan', 'proposal_1', '/worktree');
  await projector.execPublish('org_1', 'plan_1', 'repo_1', 'digest_1', [
    { logicalPath: 'plan.md', kind: 'plan', body: '# Plan' },
  ], [
    { execTaskId: 'task_1', title: 'Implement', position: 0, kind: 'implementation' },
  ]);
  await projector.execReindex('org_1', 'plan_1');
  await projector.execIngest('org_1', 'plan_1', 'plan', '/worktree');
  await projector.execPrepareCurrentTask('plan', '/worktree');
  await projector.execReadCurrentTask('plan', '/worktree');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['exec_read_plan', { plan_id: 'plan_1' }],
    ['exec_write_plan', { plan_id: 'plan_1', body: '# Plan', expected_digest: 'digest_1' }],
    ['exec_write_plan_notes', { slug: 'plan', worktree_path: '/worktree', body: '# Notes' }],
    ['exec_materialize_plan_implementation_snapshot', {
      plan_id: 'plan_1', slug: 'plan', plan_revision_id: 'revision_1', worktree_path: '/worktree', body: '# Plan',
    }],
    ['exec_bind_plan_worktree', { plan_id: 'plan_1', thread_id: 'thread_1', worktree_path: '/worktree' }],
    ['exec_claim_plan_implementation_worktree', {
      plan_id: 'plan_1', thread_id: 'thread_1', confirmed_plan_revision_id: 'revision_1',
    }],
    ['exec_get_plan_implementation_worktree', { plan_id: 'plan_1' }],
    ['exec_plan_base_drift', { plan_id: 'plan_1' }],
    ['exec_release_unusable_plan_implementation_worktree', { plan_id: 'plan_1' }],
    ['exec_list_plan_worktree_bindings'],
    ['exec_scan_worktree_plans'],
    ['exec_recover_plan_worktree_bindings'],
    ['exec_plan_content_drift', { slug: 'plan', worktree_path: '/worktree' }],
    ['exec_plan_git_propagation', { slug: 'plan', worktree_path: '/worktree' }],
    ['exec_prepare_ai_review', { slug: 'plan', run_id: 'run_1', worktree_path: '/worktree' }],
    ['exec_ingest_ai_review', {
      organization_id: 'org_1', plan_id: 'plan_1', slug: 'plan', run_id: 'run_1', worktree_path: '/worktree',
      harness_id: 'codex', model_id: 'model_1', plan_revision_id: 'revision_1', plan_digest: 'digest_1',
    }],
    ['exec_read_ai_proposal', { slug: 'plan', proposal_id: 'proposal_1', worktree_path: '/worktree' }],
    ['exec_publish', {
      organization_id: 'org_1', plan_id: 'plan_1', repository_id: 'repo_1', expected_working_digest: 'digest_1',
      documents: [{ logical_path: 'plan.md', kind: 'plan', exec_task_id: null, body: '# Plan' }],
      sub_plans: [{ exec_task_id: 'task_1', title: 'Implement', position: 0, kind: 'implementation' }],
    }],
    ['exec_reindex', { organization_id: 'org_1', plan_id: 'plan_1' }],
    ['exec_ingest', { organization_id: 'org_1', plan_id: 'plan_1', slug: 'plan', worktree_path: '/worktree' }],
    ['exec_prepare_current_task', { slug: 'plan', worktree_path: '/worktree' }],
    ['exec_read_current_task', { slug: 'plan', worktree_path: '/worktree' }],
  ]);
});

test('browser preview retains local-plan fallbacks without pretending disk truth exists', async () => {
  const disk = await import('../api/disk.js');
  const worktrees = await import('../api/worktrees.js');
  const projector = await import('../api/projector.js');

  await expect(disk.execReadPlan('plan_1')).rejects.toMatchObject({ code: 'cloud_unavailable' });
  await expect(worktrees.execBindPlanWorktree('plan_1', 'thread_1', '/worktree')).rejects.toMatchObject({ code: 'cloud_unavailable' });
  await expect(projector.execPublish('org_1', 'plan_1', 'repo_1', 'digest_1', [], [])).rejects.toMatchObject({ code: 'cloud_unavailable' });
  await expect(worktrees.execGetPlanImplementationWorktree('plan_1')).resolves.toBeNull();
  await expect(worktrees.execListPlanWorktreeBindings()).resolves.toEqual([]);
  await expect(worktrees.execPlanContentDrift('plan', '/worktree')).resolves.toEqual({ confirmed: false, contentDrift: false });
  await expect(projector.execPrepareCurrentTask('plan', '/worktree')).resolves.toBeUndefined();
  await expect(projector.execReadCurrentTask('plan', '/worktree')).resolves.toEqual({ declaration: null, reason: null });
});
