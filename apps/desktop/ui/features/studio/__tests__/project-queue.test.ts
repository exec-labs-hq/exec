import { expect, test, vi } from 'vitest';
import { createProjectQueue, MAX_PENDING_COMMITS } from '../runtime/project-queue.js';
import { at } from './support/at.js';
import type { StudioHistoryState } from '../model/project-view.js';

const history: StudioHistoryState = { revision: 1, canUndo: true, canRedo: false, undoLabel: 'First', redoLabel: null };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture(push = vi.fn(async () => history)) {
  let live = true;
  let epoch = 0;
  const onHistory = vi.fn(), onFailure = vi.fn(), onChange = vi.fn();
  const queue = createProjectQueue({ push, isLive: () => live, getEpoch: () => epoch, onHistory, onFailure, onChange });
  return { queue, push, onHistory, onFailure, onChange, retire() { live = false; }, recover() { epoch++; } };
}

test('two immediate commits remain separate and share only one finite drain owner', async () => {
  const first = deferred<StudioHistoryState>();
  const push = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce({ ...history, revision: 2 });
  const f = fixture(push);
  const a = new Uint8Array([1]), b = new Uint8Array([2]);
  expect(f.queue.admit(a, 'First')).toBe(true);
  expect(f.queue.admit(b, 'Second')).toBe(true);
  const drain = f.queue.drain();
  expect(f.queue.drain()).toBe(drain);
  expect(push).toHaveBeenCalledTimes(1);
  expect(f.queue.count).toBe(2);
  expect(f.queue.retainedBytes).toBe(2);
  first.resolve(history);
  await drain;
  expect(push.mock.calls.map(([entry]) => entry)).toEqual([{ update: a, label: 'First' }, { update: b, label: 'Second' }]);
  expect(at(at(push.mock.calls, 0), 0).update).toBe(a);
  expect(at(at(push.mock.calls, 1), 0).update).toBe(b);
  expect(f.queue.count).toBe(0);
  expect(f.queue.retainedBytes).toBe(0);
});

test('a failed head pauses admission and explicit retry preserves each update and its order', async () => {
  const failure = new Error('finite fixture failure');
  const push = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(history);
  const f = fixture(push);
  const a = new Uint8Array([1, 2]), b = new Uint8Array([3]);
  f.queue.admit(a, 'First'); f.queue.admit(b, 'Second');
  const before = f.queue.retained();
  await expect(f.queue.drain()).rejects.toBe(failure);
  expect(f.queue.paused).toBe(true);
  expect(f.queue.admit(new Uint8Array([4]), 'Refused')).toBe(false);
  expect(f.queue.retained()).toEqual(before);
  expect(f.onHistory).not.toHaveBeenCalled();
  expect(push).toHaveBeenCalledOnce();
  await f.queue.drain();
  expect(at(at(push.mock.calls, 1), 0)).toBe(before[0]);
  expect(at(at(push.mock.calls, 2), 0)).toBe(before[1]);
  expect(f.queue.count).toBe(0);
});

test('the in-flight head still consumes one of the exact 128 retained slots', async () => {
  const work = deferred<StudioHistoryState>();
  const f = fixture(vi.fn(() => work.promise));
  for (let index = 0; index < MAX_PENDING_COMMITS; index++) expect(f.queue.admit(new Uint8Array([index]), `Edit ${index}`)).toBe(true);
  const before = f.queue.retained();
  const drain = f.queue.drain();
  expect(f.queue.admit(new Uint8Array([0]), 'Refused')).toBe(false);
  expect(f.queue.count).toBe(128);
  before.forEach((entry, index) => expect(f.queue.retained()[index]).toBe(entry));
  f.retire(); work.resolve(history); await drain;
  expect(f.onHistory).not.toHaveBeenCalled();
  expect(f.queue.count).toBe(128);
});

test('account disposal fences a late push result and releases only the retired queue', async () => {
  const work = deferred<StudioHistoryState>();
  const f = fixture(vi.fn(() => work.promise));
  f.queue.admit(new Uint8Array([1]), 'First');
  const drain = f.queue.drain();
  f.queue.dispose();
  work.resolve(history); await drain;
  expect(f.onHistory).not.toHaveBeenCalled();
  expect(f.onFailure).not.toHaveBeenCalled();
  expect(f.queue.count).toBe(0);
});

test('recovery waits the old finite owner and retries its exact head without publishing old history', async () => {
  const work = deferred<StudioHistoryState>();
  const push = vi.fn().mockReturnValueOnce(work.promise).mockResolvedValueOnce(history);
  const f = fixture(push);
  const update = new Uint8Array([1, 2]);
  f.queue.admit(update, 'First');
  const head = f.queue.retained()[0];
  const oldDrain = f.queue.drain();
  f.recover();
  expect(f.queue.pendingDrain).toBe(oldDrain);
  expect(f.queue.drain()).toBe(oldDrain);
  work.resolve({ ...history, revision: 90 });
  await oldDrain;
  expect(f.onHistory).not.toHaveBeenCalled();
  expect(f.queue.retained()[0]).toBe(head);
  expect(f.queue.retainedBytes).toBe(2);
  expect(f.queue.pendingDrain).toBeNull();
  // Session recovery opens authoritatively before calling this new drain.
  await f.queue.drain();
  expect(at(at(push.mock.calls, 1), 0)).toBe(head);
  expect(at(at(push.mock.calls, 1), 0).update).toBe(update);
  expect(f.onHistory).toHaveBeenCalledExactlyOnceWith(history);
  expect(f.queue.count).toBe(0);
});

test('a late failure from the retired host cannot pause or publish into the recovery epoch', async () => {
  const work = deferred<StudioHistoryState>();
  const f = fixture(vi.fn(() => work.promise));
  f.queue.admit(new Uint8Array([1]), 'First');
  const oldDrain = f.queue.drain();
  f.recover();
  work.reject(new Error('Retired host failed'));
  await oldDrain;
  expect(f.queue.paused).toBe(false);
  expect(f.onFailure).not.toHaveBeenCalled();
  expect(f.onHistory).not.toHaveBeenCalled();
  expect(f.queue.count).toBe(1);
});
