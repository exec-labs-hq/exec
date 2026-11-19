import { afterEach, expect, test, vi } from 'vitest';
import {
  getGitWorkspace,
  getGitWorkspaceCommitDiff,
  getGitWorkspaceHistory,
  runGitWorkspaceAction,
} from '../source-control.js';
import {
  getPullRequestCatalog,
  getPullRequest,
  getPullRequestFilePatch,
  getPullRequestPage,
  runPullRequestAction,
} from '../pull-requests.js';

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock('../../client.js', () => ({ invokeFinite: invoke }));
afterEach(() => invoke.mockClear());

test('keeps folder initialization and immutable history reads on the bounded native command boundary', async () => {
  const head = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  await getGitWorkspace('/folder');
  await runGitWorkspaceAction('/folder', { kind: 'initialize', expectedRevision: 'revision' });
  await getGitWorkspaceHistory('/folder', { skip: 30, limit: 30, allRefs: false, expectedHead: head });
  await getGitWorkspaceCommitDiff('/folder', head, 'src/app.ts', base);
  expect(invoke.mock.calls).toEqual([
    ['git_workspace_snapshot', { worktree_path: '/folder' }],
    [
      'git_workspace_action',
      { worktree_path: '/folder', action: { kind: 'initialize', expectedRevision: 'revision' } },
    ],
    [
      'git_workspace_history',
      { worktree_path: '/folder', request: { skip: 30, limit: 30, allRefs: false, expectedHead: head } },
    ],
    [
      'git_workspace_commit_diff',
      { worktree_path: '/folder', request: { oid: head, path: 'src/app.ts', baseOid: base } },
    ],
  ]);
});

test('preserves PR identity, review head, patch selection and page cursor in native payloads', async () => {
  const head = 'a'.repeat(40);
  const repositoryKey = 'review-repository-key';
  await getPullRequest('/folder');
  await getPullRequestFilePatch('/folder', { number: 12, path: 'src/app.ts', headOid: head }, repositoryKey);
  await getPullRequestPage(
    '/folder',
    { number: 12, collection: 'checks', cursor: 'next', headOid: head },
    repositoryKey,
  );
  await runPullRequestAction(
    '/folder',
    { kind: 'review', number: 12, event: 'APPROVE', body: '', headOid: head },
    repositoryKey,
  );
  expect(invoke.mock.calls).toEqual([
    ['git_pr_snapshot', { worktree_path: '/folder', number: null }],
    [
      'git_pr_file_patch',
      {
        worktree_path: '/folder',
        repository_key: repositoryKey,
        request: { number: 12, path: 'src/app.ts', headOid: head },
      },
    ],
    [
      'git_pr_page',
      {
        worktree_path: '/folder',
        repository_key: repositoryKey,
        request: { number: 12, collection: 'checks', cursor: 'next', headOid: head },
      },
    ],
    [
      'git_pr_action',
      {
        worktree_path: '/folder',
        repository_key: repositoryKey,
        action: { kind: 'review', number: 12, event: 'APPROVE', body: '', headOid: head },
      },
    ],
  ]);
});

test('lists pull requests with the opaque repository identity and unchanged page cursor', async () => {
  await getPullRequestCatalog('/folder', 'provider-repository-key', 'opaque-next-page');
  expect(invoke).toHaveBeenCalledWith('git_pr_list', {
    worktree_path: '/folder',
    repository_key: 'provider-repository-key',
    request: { cursor: 'opaque-next-page' },
  });
});
