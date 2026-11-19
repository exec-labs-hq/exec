import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { usePullRequestCatalog } from '../runtime/usePullRequestCatalog.js';
import { deferred } from './fixtures.js';
import type { PullRequestCatalogPage } from '../../../../platform/tauri/git/pull-request-types.js';
const get = vi.hoisted(() => vi.fn());
vi.mock('../../../../platform/tauri/git/pull-requests.js', () => ({ getPullRequestCatalog: get }));
let root: Root;
let state: ReturnType<typeof usePullRequestCatalog>;
const item = {
  number: 12,
  title: 'Keep navigation clear',
  state: 'OPEN',
  isDraft: false,
  headRefName: 'feature/ui',
  baseRefName: 'main',
  url: 'https://github.com/example/project/pull/12',
};
const first: PullRequestCatalogPage = { items: [item], pageInfo: { hasNextPage: true, endCursor: 'next' } };
function Harness({ open = false, identity = 'repo-one' }: { open?: boolean; identity?: string }) {
  state = usePullRequestCatalog('/repo', identity, open);
  return null;
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement('div'));
  get.mockReset().mockResolvedValue(first);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

test('loads only on open, coalesces repeated opening and reuses loaded rows', async () => {
  const pending = deferred<PullRequestCatalogPage>();
  get.mockReturnValueOnce(pending.promise);
  await act(async () => root.render(<Harness />));
  expect(get).not.toHaveBeenCalled();
  await act(async () => root.render(<Harness open />));
  await act(async () => root.render(<Harness />));
  await act(async () => root.render(<Harness open />));
  expect(get).toHaveBeenCalledOnce();
  await act(async () => pending.resolve(first));
  expect(state.page?.items).toHaveLength(1);
  await act(async () => root.render(<Harness />));
  await act(async () => root.render(<Harness open />));
  expect(get).toHaveBeenCalledOnce();
});

test('a failed next page keeps its rows and cursor, and retry continues that page', async () => {
  await act(async () => root.render(<Harness open />));
  get.mockRejectedValueOnce({ code: 'provider_unavailable' });
  await act(async () => state.loadMore());
  expect(state.page).toEqual(first);
  expect(state.error).not.toBeNull();
  get.mockResolvedValueOnce({
    items: [item, { ...item, number: 13 }],
    pageInfo: { hasNextPage: false, endCursor: null },
  });
  await act(async () => state.retry());
  expect(get).toHaveBeenLastCalledWith('/repo', 'repo-one', 'next');
  expect(state.page?.items.map((item) => item.number)).toEqual([12, 13]);
});

test('a late catalog cannot populate a replacement repository picker', async () => {
  const old = deferred<PullRequestCatalogPage>();
  get.mockReturnValueOnce(old.promise);
  await act(async () => root.render(<Harness open />));
  get.mockResolvedValueOnce({ items: [{ ...item, number: 99 }], pageInfo: { hasNextPage: false, endCursor: null } });
  await act(async () => root.render(<Harness open identity="repo-two" />));
  await act(async () => old.resolve(first));
  expect(state.page?.items.map((item) => item.number)).toEqual([99]);
});
