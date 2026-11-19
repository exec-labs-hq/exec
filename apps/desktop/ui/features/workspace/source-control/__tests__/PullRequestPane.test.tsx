import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PullRequestPane } from '../components/PullRequestPane.js';
import { prSnapshot } from './fixtures.js';

const api = vi.hoisted(() => ({ get: vi.fn(), page: vi.fn(), run: vi.fn(), patch: vi.fn() }));
vi.mock('../../../../platform/tauri/git/pull-requests.js', () => ({
  getPullRequest: api.get,
  getPullRequestPage: api.page,
  runPullRequestAction: api.run,
  getPullRequestFilePatch: api.patch,
}));
vi.mock('../components/PullRequestExtras.js', () => ({ PullRequestExtras: () => null }));
let host: HTMLDivElement;
let root: Root;
function button(text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
async function enter(selector: string, value: string) {
  await act(async () => {
    const input = host.querySelector<HTMLTextAreaElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  api.get.mockReset().mockResolvedValue(prSnapshot);
  api.page.mockReset();
  api.run.mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('posts a PR conversation comment to the displayed repository and keeps failed text for correction', async () => {
  api.run.mockRejectedValueOnce(new Error('offline'));
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  await enter('[aria-label="Add comment"]', 'Please preserve keyboard navigation.');
  await act(async () => button('Add comment').click());
  expect(api.run).toHaveBeenCalledWith(
    '/repo',
    {
      kind: 'comment',
      number: 12,
      body: 'Please preserve keyboard navigation.',
    },
    prSnapshot.repositoryKey,
  );
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Add comment"]')?.value).toBe(
    'Please preserve keyboard navigation.',
  );
  await act(async () => button('Add comment').click());
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Add comment"]')?.value).toBe('');
});

test('replies to the original review comment and exposes reply pagination', async () => {
  const comment = { ...prSnapshot.pullRequest!.comments[0]!, databaseId: 42, path: 'src/app.ts', line: 10 };
  api.get.mockResolvedValue({
    ...prSnapshot,
    pullRequest: {
      ...prSnapshot.pullRequest!,
      threads: [
        {
          id: 'thread-1',
          path: 'src/app.ts',
          line: 10,
          isResolved: false,
          isOutdated: false,
          comments: [comment],
          pageInfo: { hasNextPage: true, endCursor: 'reply-cursor' },
        },
      ],
    },
  });
  api.page.mockResolvedValue({ items: [], pageInfo: { hasNextPage: false, endCursor: null } });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  await act(async () => button('Load more').click());
  expect(api.page).toHaveBeenCalledWith(
    '/repo',
    {
      number: 12,
      collection: 'threadComments',
      cursor: 'reply-cursor',
      threadId: 'thread-1',
    },
    prSnapshot.repositoryKey,
  );
  await act(async () => button('Reply').click());
  await enter('[aria-label="Reply to discussion"]', 'Added the keyboard regression test.');
  await act(async () => button('Reply to discussion').click());
  expect(api.run).toHaveBeenCalledWith(
    '/repo',
    {
      kind: 'reply',
      number: 12,
      commentId: 42,
      body: 'Added the keyboard regression test.',
    },
    prSnapshot.repositoryKey,
  );
});

test('pins a submitted review to the head commit the person inspected', async () => {
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  await act(async () => button('Write a review').click());
  await enter('[aria-label="Review summary"]', 'Checked keyboard and pointer navigation.');
  await act(async () => button('Submit review').click());
  expect(api.run).toHaveBeenCalledWith(
    '/repo',
    {
      kind: 'review',
      number: 12,
      headOid: 'a'.repeat(40),
      event: 'COMMENT',
      body: 'Checked keyboard and pointer navigation.',
    },
    prSnapshot.repositoryKey,
  );
});

test('posts a code comment only after a line from the actual GitHub patch is selected', async () => {
  api.get.mockResolvedValue({
    ...prSnapshot,
    pullRequest: {
      ...prSnapshot.pullRequest!,
      files: [{ path: 'src/app.ts', additions: 1, deletions: 1, changeType: 'MODIFIED' }],
    },
  });
  api.patch.mockResolvedValue({ patch: '@@ -2,2 +2,2 @@\n-old\n+new\n context', tooLarge: false });
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="main" />));
  await act(async () => button('src/app.ts').click());
  expect(api.patch).toHaveBeenCalledWith(
    '/repo',
    { number: 12, path: 'src/app.ts', headOid: 'a'.repeat(40) },
    prSnapshot.repositoryKey,
  );
  await enter('[aria-label="Line comment"]', 'This line needs a guard.');
  expect(button('Post line comment').disabled).toBe(true);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Comment on new line 2"]')!.click());
  await act(async () => button('Post line comment').click());
  expect(api.run).toHaveBeenCalledWith(
    '/repo',
    {
      kind: 'inlineComment',
      number: 12,
      path: 'src/app.ts',
      line: 2,
      side: 'RIGHT',
      body: 'This line needs a guard.',
      commitOid: 'a'.repeat(40),
    },
    prSnapshot.repositoryKey,
  );
});

test('explains the optional remote for local Git without making a GitHub request', async () => {
  await act(async () => root.render(<PullRequestPane rootPath="/repo" base="" remoteAvailable={false} />));
  expect(host.textContent).toContain('You can stage changes and make commits without a remote');
  expect(api.get).not.toHaveBeenCalled();
});
