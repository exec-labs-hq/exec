import { describe, expect, it } from 'vitest';

import { selectActiveWorkspace } from '../selectActiveWorkspace.js';

const repository = {
  id: 'repository_1', name: 'Exec', path: '/tmp/exec', baseBranch: 'main', origin: 'local' as const,
  createdAt: 1, updatedAt: 1,
};
const thread = {
  id: 'thread_1', repositoryId: repository.id, title: 'Main', branch: 'main', worktreePath: '/tmp/exec',
  state: 'active' as const, lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1,
};

describe('selectActiveWorkspace', () => {
  it('derives the repository only from the active thread', () => {
    expect(selectActiveWorkspace({ repositories: [repository], threads: [thread] }, thread.id)).toEqual({
      activeRepository: repository,
      activeThread: thread,
    });
    expect(selectActiveWorkspace({ repositories: [repository], threads: [thread] }, null)).toEqual({
      activeRepository: null,
      activeThread: null,
    });
  });
});
