import { afterEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  on: vi.fn(),
}));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/events.js', () => ({ on: mocks.on }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves workspace review snapshots and no-op change listeners', async () => {
  const api = await import('../api.js');

  await expect(api.reviewConsentedProviders()).resolves.toEqual([]);
  await expect(api.reviewSecretShapedPaths(['.env'])).resolves.toEqual([]);
  await expect(api.reviewListWorkspaceBatches('thread_1')).resolves.toEqual([]);
  await expect(api.reviewWorkspaceComments('batch_1')).resolves.toEqual([]);
  await expect(api.reviewWorkspaceFindingView('batch_1', 'comment_1')).resolves.toEqual({
    kind: 'unavailable', currentTreeOid: null,
  });
  await expect(api.reviewCurrentTree('thread_1')).resolves.toBeNull();
  await expect(api.onReviewChanged(vi.fn())).resolves.toBeTypeOf('function');
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.on).not.toHaveBeenCalled();
});

test('native Plan and Workspace Review APIs preserve finite commands and exact wire payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  const unlisten = vi.fn();
  const listener = vi.fn();
  mocks.on.mockResolvedValue(unlisten);
  const api = await import('../api.js');
  const reviewers = [{ runId: 'run_1', harnessId: 'codex', modelId: 'gpt-5' }];

  await api.reviewStartPlanBatch({
    operationId: 'plan_operation_1',
    batchId: 'plan_batch_1',
    organizationId: 'organization_1',
    planId: 'plan_1',
    slug: 'desktop-ui',
    worktreePath: '/tmp/desktop-ui',
    planRevisionId: 'plan_revision_1',
    reviewers,
  });
  await api.reviewStartWorkspaceBatch({
    operationId: 'operation_1',
    batchId: 'batch_1',
    threadId: 'thread_1',
    reviewers,
    secretsAcknowledged: true,
  });
  await api.reviewConsentedProviders();
  await api.reviewGrantProviderConsent('codex');
  await api.reviewRevokeProviderConsent();
  await api.reviewSecretShapedPaths(['.env', 'src/main.ts']);
  await api.reviewListWorkspaceBatches('thread_1');
  await api.reviewWorkspaceComments('batch_1');
  await api.reviewWorkspaceFindingView('batch_1', 'comment_1');
  await api.reviewCurrentTree('thread_1');
  await api.reviewOperationStatus('operation_1');
  await api.reviewStopRun('run_1');
  await api.reviewStopBatch('batch_1');
  await api.reviewReconcile();
  await expect(api.onReviewChanged(listener)).resolves.toBe(unlisten);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['review_start_plan_batch', {
      operation_id: 'plan_operation_1',
      batch_id: 'plan_batch_1',
      organization_id: 'organization_1',
      plan_id: 'plan_1',
      slug: 'desktop-ui',
      worktree_path: '/tmp/desktop-ui',
      plan_revision_id: 'plan_revision_1',
      reviewers,
    }],
    ['review_start_workspace_batch', {
      operation_id: 'operation_1', batch_id: 'batch_1', thread_id: 'thread_1', reviewers,
      secrets_acknowledged: true,
    }],
    ['review_consented_providers', {}],
    ['review_grant_provider_consent', { harness_id: 'codex' }],
    ['review_revoke_provider_consent', {}],
    ['review_secret_shaped_paths', { paths: ['.env', 'src/main.ts'] }],
    ['review_list_workspace_batches', { thread_id: 'thread_1' }],
    ['review_workspace_comments', { batch_id: 'batch_1' }],
    ['review_workspace_finding_view', { batch_id: 'batch_1', comment_id: 'comment_1' }],
    ['review_current_tree', { thread_id: 'thread_1' }],
    ['review_operation_status', { operation_id: 'operation_1' }],
    ['review_stop_run', { run_id: 'run_1' }],
    ['review_stop_batch', { batch_id: 'batch_1' }],
    ['review_reconcile', {}],
  ]);
  expect(mocks.on).toHaveBeenCalledWith('review:changed', listener);
});

test('review hooks use the final API and typed event seam without legacy IPC', () => {
  const workspaceReview = readFileSync('ui/features/reviews/workspace/useWorkspaceReview.ts', 'utf8');
  const workspaceReviewData = readFileSync('ui/features/reviews/workspace/useWorkspaceReviewData.ts', 'utf8');
  expect(workspaceReview).toContain("../api.js");
  expect(workspaceReviewData).toContain('platform/tauri/events.js');
  expect(workspaceReviewData).toContain("on('review:changed'");
  expect(workspaceReviewData).toContain('void unlisten.then((stop) => stop()).catch(() => undefined)');
  const planReview = readFileSync('ui/features/plans/editor/hooks/usePlanReview.ts', 'utf8');
  const reviewsPublic = readFileSync('ui/features/reviews/public.ts', 'utf8');
  expect(planReview).toContain('reviews/public.js');
  expect(reviewsPublic).toContain('reviewStartPlanBatch');
  expect(planReview).toContain('platform/tauri/harness/catalog.js');
});
