import { expect, test } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

test('project deletion retires its active Loops and worktrees while preserving another project', async () => {
  const host = new PlaywrightTauriHost();
  try {
    const unrelatedLoop = { ...structuredClone(host.state.loops.definitions[0]!), loopId: 'loop-other', repositoryId: 'repo-other' };
    host.state.loops.definitions.push(unrelatedLoop);
    const unrelatedRepository = { ...host.state.workspace.repositories[0]!, id: 'repo-other', path: '/workspace/other' };
    host.state.workspace.repositories.push(unrelatedRepository);
    await host.invoke('console', 'delete_repository', { repository_id: 'repo-1' });
    expect(host.state.workspace.repositories).toEqual([unrelatedRepository]);
    expect(host.state.workspace.threads).toEqual([]);
    expect(await host.invoke('console', 'loop_list')).toEqual([unrelatedLoop]);
  } finally {
    await host.dispose();
  }
});

test('failed repository deletion preserves project, worktrees and Loops', async () => {
  const host = new PlaywrightTauriHost();
  try {
    const before = structuredClone({
      repositories: host.state.workspace.repositories,
      threads: host.state.workspace.threads,
      loops: host.state.loops.definitions,
    });
    host.failNext('delete_repository', { code: 'delete_failed', message: 'Project could not be deleted.', retryable: true });
    await expect(host.invoke('console', 'delete_repository', { repository_id: 'repo-1' })).rejects.toMatchObject({ code: 'delete_failed' });
    expect({
      repositories: host.state.workspace.repositories,
      threads: host.state.workspace.threads,
      loops: host.state.loops.definitions,
    }).toEqual(before);
  } finally {
    await host.dispose();
  }
});
