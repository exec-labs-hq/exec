import { expect, test } from 'vitest';
import type { PlanStatus, RemotePlan } from '../../model/contracts.js';
import { groupPlansForBoard } from '../model/columns.js';

function plan(
  id: string,
  status: PlanStatus,
  updatedAt: string,
  confirmedPlanRevisionId?: string,
): RemotePlan {
  return {
    id,
    organizationId: 'org_1',
    cloudRepositoryId: 'repository_1',
    ownerUserId: 'user_1',
    title: id,
    slug: id,
    status,
    priority: 'none',
    branch: 'main',
    confirmedPlanRevisionId,
    version: 1,
    createdAt: '2026-09-19T08:00:00.000Z',
    updatedAt,
    repositoryName: 'Exec',
    canonicalRemote: 'https://example.com/exec.git',
    repositoryOrigin: 'remote',
  };
}

test('board keeps unconfirmed plans in Draft and sorts each derived lane by recency', () => {
  const grouped = groupPlansForBoard([
    plan('unconfirmed-done', 'done', '2026-09-19T11:00:00.000Z'),
    plan('older-planning', 'planning', '2026-09-19T09:00:00.000Z', 'revision_1'),
    plan('newer-backlog', 'backlog', '2026-09-19T10:00:00.000Z', 'revision_2'),
    plan('blocked', 'blocked', '2026-09-19T08:00:00.000Z', 'revision_3'),
    plan('review', 'review', '2026-09-19T07:00:00.000Z', 'revision_4'),
    plan('done', 'done', '2026-09-19T06:00:00.000Z', 'revision_5'),
  ]);

  expect(grouped.draft.map(({ id }) => id)).toEqual(['unconfirmed-done']);
  expect(grouped.blocked.map(({ id }) => id)).toEqual(['blocked']);
  expect(grouped.in_progress.map(({ id }) => id)).toEqual(['newer-backlog', 'older-planning']);
  expect(grouped.review.map(({ id }) => id)).toEqual(['review']);
  expect(grouped.done.map(({ id }) => id)).toEqual(['done']);
});
