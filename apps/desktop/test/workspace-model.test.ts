import assert from 'node:assert/strict';
import test from 'node:test';

import { latestRepositoryThread } from '../ui/entities/workspace/model/latest-repository-thread.js';
import type { Thread } from '../ui/entities/workspace/model/workspace.js';

function thread(overrides: Partial<Thread> & Pick<Thread, 'id' | 'repositoryId' | 'lastActive'>): Thread {
  return {
    title: 'Thread',
    branch: 'main',
    worktreePath: `/tmp/${overrides.id}`,
    state: 'active',
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

test('latestRepositoryThread prefers the active thread when it belongs to the repository', () => {
  const threads = [
    thread({ id: 'a', repositoryId: 'repo-1', lastActive: 1 }),
    thread({ id: 'b', repositoryId: 'repo-1', lastActive: 99 }),
  ];
  // 'a' is older but active, so it wins over the more-recent 'b'.
  const chosen = latestRepositoryThread(threads, 'repo-1', 'a');
  assert.equal(chosen?.id, 'a');
});

test('latestRepositoryThread ignores an active thread from another repository', () => {
  const threads = [
    thread({ id: 'other', repositoryId: 'repo-2', lastActive: 1 }),
    thread({ id: 'x', repositoryId: 'repo-1', lastActive: 5 }),
    thread({ id: 'y', repositoryId: 'repo-1', lastActive: 20 }),
  ];
  // The active thread belongs to repo-2, so fall back to the most recent repo-1 thread.
  const chosen = latestRepositoryThread(threads, 'repo-1', 'other');
  assert.equal(chosen?.id, 'y');
});

test('latestRepositoryThread falls back to the most recently active thread when none is active', () => {
  const threads = [
    thread({ id: 'x', repositoryId: 'repo-1', lastActive: 5 }),
    thread({ id: 'y', repositoryId: 'repo-1', lastActive: 20 }),
  ];
  const chosen = latestRepositoryThread(threads, 'repo-1', null);
  assert.equal(chosen?.id, 'y');
});

test('latestRepositoryThread returns null when the repository has no thread', () => {
  const threads = [thread({ id: 'x', repositoryId: 'repo-2', lastActive: 5 })];
  assert.equal(latestRepositoryThread(threads, 'repo-1', 'x'), null);
});

test('latestRepositoryThread does not mutate the input order', () => {
  const threads = [
    thread({ id: 'x', repositoryId: 'repo-1', lastActive: 5 }),
    thread({ id: 'y', repositoryId: 'repo-1', lastActive: 20 }),
  ];
  latestRepositoryThread(threads, 'repo-1', null);
  assert.deepEqual(threads.map((candidate) => candidate.id), ['x', 'y']);
});
