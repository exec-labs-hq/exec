import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { usePullRequest } from '../runtime/usePullRequest.js';
import { deferred, prSnapshot } from './fixtures.js';
import type { PullRequestSnapshot } from '../../../../platform/tauri/git/pull-request-types.js';

const api = vi.hoisted(() => ({ get: vi.fn(), page: vi.fn(), run: vi.fn() }));
vi.mock('../../../../platform/tauri/git/pull-requests.js', () => ({
  getPullRequest: api.get,
  getPullRequestPage: api.page,
  runPullRequestAction: api.run,
}));
let host: HTMLDivElement;
let root: Root;
let state: ReturnType<typeof usePullRequest>;
function Harness({ path = '/repo', number }: { path?: string; number?: number }) {
  state = usePullRequest(path, number);
  return null;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  root = createRoot(host);
  api.get.mockReset().mockResolvedValue(prSnapshot);
  api.page.mockReset();
  api.run.mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('keeps late PR snapshots out of a replacement root', async () => {
  const old = deferred<PullRequestSnapshot>();
  api.get.mockReturnValueOnce(old.promise);
  await act(async () => root.render(<Harness />));
  await act(async () => root.render(<Harness path="/other" number={12} />));
  await act(async () => old.resolve({ repository: 'stale/repo', pullRequest: null }));
  expect(state.snapshot?.repository).toBe('example/project');
});

test('appends every page without duplicate comments and retains cursor on a failed next page', async () => {
  await act(async () => root.render(<Harness />));
  const second = { ...prSnapshot.pullRequest!.comments[0]!, id: 'second', body: 'The second page' };
  api.page.mockResolvedValueOnce({
    items: [prSnapshot.pullRequest!.comments[0], second],
    pageInfo: { hasNextPage: true, endCursor: 'next' },
  });
  await act(async () => state.loadMore('comments', { hasNextPage: true, endCursor: 'first' }));
  expect(state.snapshot?.pullRequest?.comments.map((comment) => comment.id)).toEqual(['comment-1', 'second']);
  api.page.mockRejectedValueOnce(new Error('offline'));
  await act(async () => state.loadMore('comments', { hasNextPage: true, endCursor: 'next' }));
  expect(state.snapshot?.pullRequest?.pageInfo.comments).toEqual({ hasNextPage: true, endCursor: 'next' });
  expect(state.snapshot?.pullRequest?.comments).toHaveLength(2);
});

test('sends one review mutation, keeps failure scoped and never retries automatically', async () => {
  await act(async () => root.render(<Harness />));
  const pending = deferred<unknown>();
  api.run.mockReturnValueOnce(pending.promise);
  let first!: Promise<boolean>;
  let second!: Promise<boolean>;
  await act(async () => {
    first = state.run({ kind: 'comment', number: 12, body: 'A considered reply' });
    second = state.run({ kind: 'comment', number: 12, body: 'A duplicate' });
  });
  expect(api.run).toHaveBeenCalledOnce();
  expect(await second).toBe(false);
  await act(async () => pending.reject(new Error('offline')));
  expect(await first).toBe(false);
  expect(state.error).toContain('Your draft is kept');
  expect(api.get).toHaveBeenCalledOnce();
});

test('ignores a page from a PR selected before the current PR', async () => {
  await act(async () => root.render(<Harness number={12} />));
  const page = deferred<{ items: unknown[]; pageInfo: { hasNextPage: boolean; endCursor: null } }>();
  api.page.mockReturnValueOnce(page.promise);
  let load!: Promise<void>;
  await act(async () => {
    load = state.loadMore('comments', { hasNextPage: true, endCursor: 'next' });
  });
  api.get.mockResolvedValue({ ...prSnapshot, pullRequest: { ...prSnapshot.pullRequest!, number: 13, comments: [] } });
  await act(async () => root.render(<Harness number={13} />));
  await act(async () =>
    page.resolve({ items: [prSnapshot.pullRequest!.comments[0]], pageInfo: { hasNextPage: false, endCursor: null } }),
  );
  await load;
  expect(state.snapshot?.pullRequest?.number).toBe(13);
  expect(state.snapshot?.pullRequest?.comments).toEqual([]);
});

test('does not resubmit an unknown PR outcome until explicit refresh succeeds', async () => {
  await act(async () => root.render(<Harness />));
  api.run.mockRejectedValueOnce({ code: 'github_outcome_unknown' });
  await act(async () => state.run({ kind: 'comment', number: 12, body: 'Only one comment' }));
  expect(state.blocked).toBe(true);
  await act(async () => state.run({ kind: 'comment', number: 12, body: 'Only one comment' }));
  expect(api.run).toHaveBeenCalledOnce();
  await act(async () => state.refresh());
  expect(state.blocked).toBe(false);
  await act(async () => state.run({ kind: 'comment', number: 12, body: 'After checking the result' }));
  expect(api.run).toHaveBeenCalledTimes(2);
});

test('never invents a legacy repository identity for a hosted write', async () => {
  api.get.mockResolvedValue({ ...prSnapshot, repositoryKey: undefined });
  await act(async () => root.render(<Harness />));
  await act(async () => state.run({ kind: 'comment', number: 12, body: 'Inspect the identity first' }));
  expect(api.run).not.toHaveBeenCalled();
  expect(state.error).toContain('Refresh this pull request');
});
