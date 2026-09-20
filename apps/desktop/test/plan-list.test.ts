import assert from 'node:assert/strict';
import test from 'node:test';
import { groupPlansForList } from '../ui/features/goals/list/model/groups.js';
import type { RemotePlan } from '../ui/features/goals/public.js';

function plan(overrides: Partial<RemotePlan>): RemotePlan {
  return {
    id: 'plan_1',
    organizationId: 'org_1',
    cloudRepositoryId: 'repository_1',
    ownerUserId: 'user_1',
    title: 'Plan',
    slug: 'plan',
    status: 'in_progress',
    priority: 'none',
    branch: '',
    confirmedPlanRevisionId: 'revision_1',
    version: 1,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    repositoryName: 'Repository',
    canonicalRemote: 'github.com/example/repository',
    repositoryOrigin: 'cloud',
    ...overrides,
  };
}

test('the List groups by repository and keeps lifecycle before newest-first order', () => {
  const groups = groupPlansForList([
    plan({ id: 'done', title: 'Done', status: 'done', updatedAt: '2026-09-03T00:00:00Z' }),
    plan({ id: 'latest', title: 'Latest', status: 'in_progress', updatedAt: '2026-09-04T00:00:00Z' }),
    plan({ id: 'draft', title: 'Draft', status: 'in_progress', confirmedPlanRevisionId: undefined, updatedAt: '2026-09-01T00:00:00Z' }),
    plan({ id: 'earlier', title: 'Earlier', status: 'in_progress', updatedAt: '2026-09-02T00:00:00Z' }),
    plan({ id: 'alpha', title: 'Alpha', repositoryName: 'Alpha', updatedAt: '2026-09-05T00:00:00Z' }),
  ], '');

  assert.deepEqual(groups.map((group) => group.repository), ['Alpha', 'Repository']);
  assert.deepEqual(groups[1]?.plans.map((entry) => entry.id), ['draft', 'latest', 'earlier', 'done']);
});

test('the List filters by either plan title or repository without changing list group labels', () => {
  const plans = [
    plan({ id: 'one', title: 'Accessible settings', repositoryName: 'Console' }),
    plan({ id: 'two', title: 'Audit cards', repositoryName: 'Platform' }),
  ];

  assert.deepEqual(
    groupPlansForList(plans, 'settings').map((group) => [group.repository, group.plans.map((entry) => entry.id)]),
    [['Console', ['one']]],
  );
  assert.deepEqual(
    groupPlansForList(plans, 'platform').map((group) => [group.repository, group.plans.map((entry) => entry.id)]),
    [['Platform', ['two']]],
  );
});
