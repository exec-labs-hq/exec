import { expect, it } from 'vitest';
import type { GitWorkspaceSnapshot } from '../../ui/platform/tauri/git/source-control-types.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { setSourceControlFixture } from '../host/source-control-handlers.js';

it('serves source control with isolated staged changes and explicit hosted fixtures', async () => {
  const host = new PlaywrightTauriHost();
  const root = host.state.workspace.threads[0]!.worktreePath;
  const other = host.state.workspace.repositories[0]!.path;
  const snapshot = (path = root): Promise<GitWorkspaceSnapshot> =>
    host.invoke('console', 'git_workspace_snapshot', {
      worktree_path: path,
    }) as Promise<GitWorkspaceSnapshot>;
  try {
    const initial = await snapshot();
    expect(initial).toMatchObject({
      isRepository: true,
      hasRemote: true,
      head: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    expect(initial.files[0]).toMatchObject({
      path: 'src/index.ts',
      indexStatus: ' ',
      worktreeStatus: 'M',
    });
    await host.invoke('console', 'git_workspace_action', {
      worktree_path: root,
      action: {
        kind: 'stage',
        paths: ['src/index.ts'],
        expectedRevision: initial.revision,
      },
    });
    const staged = await snapshot();
    expect(staged.files[0]).toMatchObject({
      indexStatus: 'M',
      worktreeStatus: ' ',
    });
    expect((await snapshot(other)).files[0]).toMatchObject({
      indexStatus: ' ',
      worktreeStatus: 'M',
    });
    await expect(
      host.invoke('console', 'git_workspace_action', {
        worktree_path: root,
        action: {
          kind: 'commit',
          message: 'Stale click',
          expectedRevision: initial.revision,
        },
      }),
    ).rejects.toMatchObject({ code: 'repository_changed' });
    await host.invoke('console', 'git_workspace_action', {
      worktree_path: root,
      action: {
        kind: 'commit',
        message: 'Fixture commit',
        expectedRevision: staged.revision,
      },
    });
    expect((await snapshot()).files).toEqual([]);
    expect(
      await host.invoke('console', 'git_workspace_history', {
        worktree_path: root,
        request: { skip: 0, limit: 10, allRefs: false },
      }),
    ).toMatchObject({
      commits: [{ subject: 'Fixture commit' }],
      hasMore: false,
    });
    expect(await host.invoke('console', 'git_pr_snapshot', { worktree_path: root })).toMatchObject({
      defaultBranch: 'main',
      pullRequest: null,
    });
    await expect(
      host.invoke('console', 'git_pr_action', {
        worktree_path: root,
        action: { kind: 'comment', number: 1, body: 'Do not post externally' },
      }),
    ).rejects.toMatchObject({ code: 'fixture_unsupported' });
    const plainFolder = '/workspace/plain-folder';
    setSourceControlFixture(host, plainFolder, {
      snapshot: {
        isRepository: false,
        hasRemote: false,
        head: null,
        branch: null,
        upstream: null,
        files: [],
      },
      catalog: {
        items: [
          {
            number: 42,
            title: 'Improve source control',
            state: 'OPEN',
            isDraft: false,
            headRefName: 'source-control-changes',
            baseRefName: 'main',
            url: 'https://github.com/exec/repository/pull/42',
          },
        ],
        pageInfo: { hasNextPage: true, endCursor: 'next-prs' },
      },
      pages: {
        comments: {
          items: [],
          pageInfo: { hasNextPage: true, endCursor: 'next-comments' },
        },
      },
      patches: {
        'src/index.ts': {
          patch: '@@ -1 +1 @@\n-before\n+after',
          tooLarge: false,
        },
      },
    });
    expect(await snapshot(plainFolder)).toMatchObject({ isRepository: false });
    await host.invoke('console', 'git_workspace_action', {
      worktree_path: plainFolder,
      action: { kind: 'initialize' },
    });
    expect(await snapshot(plainFolder)).toMatchObject({
      isRepository: true,
      hasRemote: false,
      head: null,
    });
    expect(
      await host.invoke('console', 'git_pr_list', {
        worktree_path: plainFolder,
        repository_key: 'fixture-key',
        request: { cursor: null },
      }),
    ).toMatchObject({
      items: [{ number: 42 }],
      pageInfo: { hasNextPage: true, endCursor: 'next-prs' },
    });
    expect(
      await host.invoke('console', 'git_pr_page', {
        worktree_path: plainFolder,
        request: { number: 1, collection: 'comments', cursor: 'first' },
      }),
    ).toMatchObject({
      pageInfo: { hasNextPage: true, endCursor: 'next-comments' },
    });
    expect(
      await host.invoke('console', 'git_pr_file_patch', {
        worktree_path: plainFolder,
        request: { number: 1, path: 'src/index.ts', headOid: 'a'.repeat(40) },
      }),
    ).toMatchObject({
      patch: expect.stringContaining('+after'),
      tooLarge: false,
    });
  } finally {
    await host.dispose();
  }
});
