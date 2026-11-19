import type { GitWorkspaceSnapshot } from '../../../../platform/tauri/git/source-control-types.js';
import type { PullRequestSnapshot } from '../../../../platform/tauri/git/pull-request-types.js';

export const gitSnapshot: GitWorkspaceSnapshot = {
  isRepository: true,
  hasRemote: true,
  revision: 'revision-1',
  branch: 'feature/example',
  head: 'a'.repeat(40),
  upstream: 'origin/feature/example',
  ahead: 1,
  behind: 0,
  files: [
    { path: 'src/app.ts', indexStatus: 'M', worktreeStatus: 'M', additions: 2, deletions: 1 },
    { path: 'new.ts', indexStatus: '?', worktreeStatus: '?', additions: 1, deletions: 0 },
  ],
  branches: [
    { name: 'main', current: false, remote: false },
    { name: 'feature/example', current: true, remote: false },
  ],
  commits: [{ oid: 'a'.repeat(40), subject: 'Add a useful change', author: 'A Person', date: '2026-11-18' }],
  stashes: [],
  operation: null,
};
const page = { hasNextPage: false, endCursor: null };
export const prSnapshot: PullRequestSnapshot = {
  repository: 'example/project',
  repositoryKey: 'github|https://github.com/example/project|example/project',
  pullRequest: {
    number: 12,
    title: 'Improve project navigation',
    body: 'Keep navigation predictable.',
    url: 'https://github.com/example/project/pull/12',
    state: 'OPEN',
    isDraft: false,
    baseRefName: 'main',
    headRefName: 'feature/example',
    headRefOid: 'a'.repeat(40),
    mergeable: 'MERGEABLE',
    reviewDecision: 'REVIEW_REQUIRED',
    comments: [
      {
        id: 'comment-1',
        databaseId: 1,
        author: 'reviewer',
        body: 'Please add a regression case.',
        url: 'https://github.com/example/project/pull/12#issuecomment-1',
        createdAt: '2026-11-18T10:00:00Z',
        path: null,
        line: null,
        diffHunk: null,
      },
    ],
    reviews: [],
    threads: [],
    checks: [],
    files: [],
    pageInfo: { comments: page, reviews: page, threads: page, files: page, checks: page },
  },
};
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
