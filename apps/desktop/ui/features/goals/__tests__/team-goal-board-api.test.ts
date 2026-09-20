import { expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));

import { teamGoalBoardList } from '../api/team-board.js';

test('team Goals use the cloud projection and cannot acquire local execution fields', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({
    goals: [{
      id: 'goal_1', organizationId: 'org_1', cloudRepositoryId: 'repo_1', ownerUserId: 'user_2',
      key: 'EXE-14', slug: 'reduce-flakes', title: 'Reduce flakes', objective: 'Repair the flaky tests.',
      origin: 'schedule', priority: 'high', version: 2,
      createdAt: '2026-09-19T09:00:00Z', updatedAt: '2026-09-19T10:00:00Z',
      repositoryName: 'vox', canonicalRemote: 'github.com/exec/vox', repositoryOrigin: 'remote',
      plan: { id: 'plan_1', title: 'Release checklist' },
      latestRun: { id: 'run_1', goalId: 'goal_1', attemptNo: 1, phase: 'running', outcome: null, progressSummary: 'Review the rollout checks.' },
    }],
    nextCursor: null,
  });

  const page = await teamGoalBoardList('org_1');

  expect(mocks.invokeFinite).toHaveBeenCalledWith('cloud_goal_list', {
    organization_id: 'org_1', cloud_repository_id: null, cursor: null, limit: 100,
  });
  const item = page.items[0]!;
  expect(item.isLocal).toBe(false);
  if (item.isLocal !== false) throw new Error('Expected a team Goal projection.');
  expect(item.plan).toEqual({ id: 'plan_1', title: 'Release checklist' });
  expect(item.latestRun?.progressSummary).toBe('Review the rollout checks.');
  expect(item.latestRun).not.toHaveProperty('threadId');
  expect(item).not.toHaveProperty('localWorkers');
});
