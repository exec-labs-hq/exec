import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Notification } from '../../model/contracts.js';
import { useInbox } from '../useInbox.js';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  summary: vi.fn(),
  markRead: vi.fn(),
  dismiss: vi.fn(),
  listeners: new Map<string, () => void>(),
}));

vi.mock('../../api.js', () => ({
  PAGE_SIZE: 2,
  notificationList: mocks.list,
  notificationSummary: mocks.summary,
  notificationsMarkRead: mocks.markRead,
  notificationDismiss: mocks.dismiss,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: (name: string, handler: () => void) => {
    mocks.listeners.set(name, handler);
    return Promise.resolve(() => mocks.listeners.delete(name));
  },
}));

const row = (id: string, occurredAtMs: number): Notification => ({
  id, shape: 'event', source: 'loops', kind: 'loops.run.ready', severity: 'info',
  subjectKind: 'run', subjectId: id, groupKey: null, projectId: null, reasonCode: null,
  params: '{}', itemCount: 1, occurredAtMs, resolvedAtMs: null, readAtMs: null,
});
const NEWEST = [row('d', 4), row('c', 3)];
const OLDER = [row('b', 2)];

let root: Root;
let host: HTMLDivElement;
let inbox: ReturnType<typeof useInbox>;
function Probe(): null {
  inbox = useInbox();
  return null;
}
const settle = () => act(async () => { await Promise.resolve(); });

beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.summary.mockResolvedValue({ unread: 3, openBySource: {} });
  mocks.markRead.mockResolvedValue(undefined);
  mocks.dismiss.mockResolvedValue(undefined);
  mocks.list.mockImplementation((_filter, after) => Promise.resolve(after ? OLDER : NEWEST));
  await act(async () => root.render(<Probe />));
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  mocks.listeners.clear();
});

const ids = () => inbox.raw.map((item) => item.id);

test('a full page offers more, and more continues from the last row', async () => {
  expect(ids()).toEqual(['d', 'c']);
  expect(inbox.hasMore).toBe(true);
  await act(async () => inbox.loadMore());
  expect(mocks.list).toHaveBeenLastCalledWith({ kind: 'all' }, { occurredAtMs: 3, id: 'c' });
  expect(ids()).toEqual(['d', 'c', 'b']);
  expect(inbox.hasMore).toBe(false);
});

test('a change event refreshes every page already loaded instead of dropping them', async () => {
  await act(async () => inbox.loadMore());
  mocks.list.mockClear();
  await act(async () => mocks.listeners.get('exec://notifications-changed')?.());
  await settle();
  expect(mocks.list).toHaveBeenCalledTimes(2);
  expect(ids()).toEqual(['d', 'c', 'b']);
});

test('switching filter starts from the first page of the new filter', async () => {
  await act(async () => inbox.loadMore());
  await act(async () => inbox.setFilter({ kind: 'needs_action' }));
  await settle();
  expect(mocks.list).toHaveBeenLastCalledWith({ kind: 'needs_action' }, undefined);
  expect(ids()).toEqual(['d', 'c']);
});

test('setting the same filter again does not reload', async () => {
  mocks.list.mockClear();
  await act(async () => inbox.setFilter({ kind: 'all' }));
  expect(mocks.list).not.toHaveBeenCalled();
});

test('marking read is optimistic, and a failed write re-reads and reports it', async () => {
  mocks.markRead.mockRejectedValueOnce(new Error('offline'));
  let saved = true;
  await act(async () => { saved = await inbox.markAllRead(); });
  expect(saved).toBe(false);
  expect(mocks.summary.mock.calls.length).toBeGreaterThan(1);
});

test('dismissing removes the row at once and re-reads afterwards', async () => {
  mocks.list.mockClear();
  await act(async () => inbox.dismiss('d'));
  await settle();
  expect(mocks.dismiss).toHaveBeenCalledWith('d');
  expect(mocks.list).toHaveBeenCalled();
});

// Races: filter-distinct rows and deferred reads/writes.
const NEEDS = [row('n2', 20), row('n1', 10)];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const byFilter = () =>
  mocks.list.mockImplementation((filter, after) =>
    Promise.resolve(filter.kind === 'needs_action' ? NEEDS : after ? OLDER : NEWEST));
const change = () => act(async () => mocks.listeners.get('exec://notifications-changed')?.());

test('a dismiss that settles after a filter change cannot restore the old filter rows', async () => {
  byFilter();
  const write = deferred<undefined>();
  mocks.dismiss.mockReturnValueOnce(write.promise);
  await act(async () => inbox.dismiss('d'));
  await act(async () => inbox.setFilter({ kind: 'needs_action' }));
  await settle();
  await act(async () => { write.resolve(undefined); await write.promise; });
  await settle();
  expect(ids()).toEqual(['n2', 'n1']);
});

test('a failed mark-read that settles after a filter change re-reads the new filter', async () => {
  byFilter();
  const write = deferred<undefined>();
  mocks.markRead.mockReturnValueOnce(write.promise);
  let saved = true;
  await act(async () => { void inbox.markAllRead().then((ok) => { saved = ok; }); });
  await act(async () => inbox.setFilter({ kind: 'needs_action' }));
  await settle();
  await act(async () => { write.reject(new Error('offline')); await write.promise.catch(() => undefined); });
  await settle();
  expect(ids()).toEqual(['n2', 'n1']);
  expect(saved).toBe(false);
});

test('a discarded show-older read from another filter does not inflate the page count', async () => {
  byFilter();
  const older = deferred<Notification[]>();
  mocks.list.mockReturnValueOnce(older.promise);
  await act(async () => inbox.loadMore());
  await act(async () => inbox.setFilter({ kind: 'needs_action' }));
  await settle();
  await act(async () => { older.resolve(OLDER); await older.promise; });
  mocks.list.mockClear();
  await change();
  await settle();
  expect(mocks.list).toHaveBeenCalledTimes(1);
  expect(ids()).toEqual(['n2', 'n1']);
});

test('a poll or event during show-older keeps the click and the older rows', async () => {
  const older = deferred<Notification[]>();
  mocks.list.mockReturnValueOnce(older.promise);
  await act(async () => inbox.loadMore());
  await change();
  await act(async () => { older.resolve(OLDER); await older.promise; });
  await settle();
  await settle();
  expect(ids()).toEqual(['d', 'c', 'b']);
});

test('a double click on show-older reads the same cursor once', async () => {
  const older = deferred<Notification[]>();
  mocks.list.mockClear();
  mocks.list.mockReturnValueOnce(older.promise);
  await act(async () => { inbox.loadMore(); inbox.loadMore(); });
  await act(async () => { older.resolve(OLDER); await older.promise; });
  await settle();
  expect(mocks.list).toHaveBeenCalledTimes(1);
  expect(ids()).toEqual(['d', 'c', 'b']);
});

test('overlapping refreshes coalesce into one follow-up read', async () => {
  const first = deferred<Notification[]>();
  mocks.list.mockClear();
  mocks.list.mockReturnValueOnce(first.promise);
  await change();
  await change();
  await change();
  await act(async () => { first.resolve(NEWEST); await first.promise; });
  await settle();
  await settle();
  expect(mocks.list).toHaveBeenCalledTimes(2);
});

test('a read that started before mark-all-read cannot bring back unread rows', async () => {
  const stale = deferred<Notification[]>();
  mocks.list.mockReturnValueOnce(stale.promise);
  await change();
  await act(async () => { await inbox.markAllRead(); });
  mocks.list.mockImplementation(() => Promise.resolve(NEWEST.map((r) => ({ ...r, readAtMs: 9 }))));
  await act(async () => { stale.resolve(NEWEST); await stale.promise; });
  await settle();
  await settle();
  expect(inbox.raw.every((item) => item.readAtMs !== null)).toBe(true);
});

test('nothing is read after unmount, even if a refresh was queued', async () => {
  const first = deferred<Notification[]>();
  mocks.list.mockClear();
  mocks.list.mockReturnValueOnce(first.promise);
  await change();
  await change();
  await act(async () => root.unmount());
  await act(async () => { first.resolve(NEWEST); await first.promise; });
  await settle();
  expect(mocks.list).toHaveBeenCalledTimes(1);
  root = createRoot(host);
});

test.each(['dismiss', 'failed mark-read'])('a late %s completion cannot restart reads after unmount', async (kind) => {
  const write = deferred<undefined>();
  if (kind === 'dismiss') {
    mocks.dismiss.mockReturnValueOnce(write.promise);
    await act(async () => inbox.dismiss('d'));
  } else {
    mocks.markRead.mockReturnValueOnce(write.promise);
    await act(async () => { void inbox.markAllRead(); });
  }
  await act(async () => root.unmount());
  mocks.list.mockClear();
  await act(async () => {
    if (kind === 'dismiss') write.resolve(undefined);
    else write.reject(new Error('offline'));
    await write.promise.catch(() => undefined);
  });
  await settle();
  expect(mocks.list).not.toHaveBeenCalled();
  root = createRoot(host);
});
