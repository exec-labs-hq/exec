import { afterEach, expect, test, vi } from 'vitest';
import type { CreatePlanInput } from '../model/contracts.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview keeps cloud plan reads unavailable and sends writes through the finite client', async () => {
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');

  await expect(api.planList('org_1')).rejects.toEqual({
    code: 'cloud_unavailable',
    message: "Couldn't load your workspace. Try again.",
    retryable: true,
    suggestedAction: { kind: 'retry', label: 'Try again' },
  });
  await expect(api.planGet('org_1', 'plan_1')).rejects.toMatchObject({ code: 'cloud_unavailable' });
  await expect(api.planCreate('org_1', createInput)).rejects.toMatchObject({ code: 'cloud_unavailable' });

  await api.planAddComment('org_1', 'plan_1', 'comment_1', 'revision_1', null, 'Summary', 'text', 'body', 'key_1');
  await api.planSetCommentState('org_1', 'plan_1', 'comment_1', 'resolved', 'key_2');
  await api.planSetPriority('org_1', 'plan_1', 'high', 4, 'key_3');
  await api.planStartAIReview('org_1', 'plan_1', 'run_1', 'revision_1', 'harness_1', 'model_1', 'key_4');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['plan_add_comment', {
      organization_id: 'org_1', plan_id: 'plan_1', comment_id: 'comment_1',
      plan_revision_id: 'revision_1', parent_comment_id: null,
      anchor_section: 'Summary', anchor_selection: 'text', body: 'body', idempotency_key: 'key_1',
    }],
    ['plan_set_comment_state', {
      organization_id: 'org_1', plan_id: 'plan_1', comment_id: 'comment_1', state: 'resolved', idempotency_key: 'key_2',
    }],
    ['plan_set_priority', {
      organization_id: 'org_1', plan_id: 'plan_1', priority: 'high', expected_version: 4, idempotency_key: 'key_3',
    }],
    ['plan_start_ai_review', {
      organization_id: 'org_1', plan_id: 'plan_1', run_id: 'run_1', plan_revision_id: 'revision_1',
      harness_id: 'harness_1', model_id: 'model_1', idempotency_key: 'key_4',
    }],
  ]);
});

const createInput = {
  id: 'plan_1',
  title: 'Modernize desktop UI',
  slug: 'desktop-ui',
  canonicalRemote: 'github.com/exec/vox',
  repositoryOrigin: 'remote',
  repositoryName: 'vox',
  branch: 'main',
  baseCommit: 'abc123',
} satisfies CreatePlanInput;

test('native Plan API preserves each command literal and wire payload', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');

  await api.planList('org_1');
  await api.planList('org_1', { repositoryId: 'repository_1', status: 'planning', cursor: 'cursor_1', limit: 25 });
  await api.planGet('org_1', 'plan_1');
  await api.planCreate('org_1', createInput);
  await api.planAddComment('org_1', 'plan_1', 'comment_1', 'revision_1', 'parent_1', 'Summary', 'text', 'body', 'key_1');
  await api.planSetCommentState('org_1', 'plan_1', 'comment_1', 'open', 'key_2');
  await api.planSetPriority('org_1', 'plan_1', 'urgent', 4, 'key_3');
  await api.planStartAIReview('org_1', 'plan_1', 'run_1', 'revision_1', 'harness_1', 'model_1', 'key_4');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['plan_list', { organization_id: 'org_1', repository_id: null, status: null, cursor: null, limit: null }],
    ['plan_list', {
      organization_id: 'org_1', repository_id: 'repository_1', status: 'planning', cursor: 'cursor_1', limit: 25,
    }],
    ['plan_get', { organization_id: 'org_1', plan_id: 'plan_1' }],
    ['plan_create', {
      organization_id: 'org_1', id: 'plan_1', title: 'Modernize desktop UI', slug: 'desktop-ui',
      canonical_remote: 'github.com/exec/vox', repository_origin: 'remote', repository_name: 'vox',
      branch: 'main', base_commit: 'abc123',
    }],
    ['plan_add_comment', {
      organization_id: 'org_1', plan_id: 'plan_1', comment_id: 'comment_1',
      plan_revision_id: 'revision_1', parent_comment_id: 'parent_1',
      anchor_section: 'Summary', anchor_selection: 'text', body: 'body', idempotency_key: 'key_1',
    }],
    ['plan_set_comment_state', {
      organization_id: 'org_1', plan_id: 'plan_1', comment_id: 'comment_1', state: 'open', idempotency_key: 'key_2',
    }],
    ['plan_set_priority', {
      organization_id: 'org_1', plan_id: 'plan_1', priority: 'urgent', expected_version: 4, idempotency_key: 'key_3',
    }],
    ['plan_start_ai_review', {
      organization_id: 'org_1', plan_id: 'plan_1', run_id: 'run_1', plan_revision_id: 'revision_1',
      harness_id: 'harness_1', model_id: 'model_1', idempotency_key: 'key_4',
    }],
  ]);
});
