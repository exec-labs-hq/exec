import assert from 'node:assert/strict';
import test from 'node:test';
import { createGitStatusRefreshController } from '../ui/features/workspace/changes/model/git-status-refresh.js';

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test('working-tree refresh is single-flight and an older result cannot replace a newer request', async () => {
  const first = deferred<string[]>();
  const second = deferred<string[]>();
  const loads = [first, second];
  const published: string[][] = [];
  const scheduled: Array<() => void> = [];
  const controller = createGitStatusRefreshController({
    load: () => loads.shift()!.promise,
    publish: (value) => published.push(value),
    reject: () => assert.fail('the fixture does not reject'),
    schedule: (_delay, work) => {
      scheduled.push(work);
      return () => undefined;
    },
    intervalMs: 3_000,
  });

  controller.start();
  controller.refresh();
  controller.refresh();
  assert.equal(loads.length, 1, 'refreshes must not overlap the in-flight Git request');

  first.resolve(['stale']);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(published, [], 'a superseded completion must never publish');
  assert.equal(loads.length, 0, 'one trailing refresh must coalesce all pending requests');

  second.resolve(['current']);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(published, [['current']]);
  assert.equal(scheduled.length, 1, 'polling begins only after the request settles');
  controller.dispose();
});

test('a paused working-tree refresh loop performs no background Git work', async () => {
  let loadCount = 0;
  const controller = createGitStatusRefreshController({
    load: async () => { loadCount += 1; return []; },
    publish: () => undefined,
    reject: () => undefined,
    schedule: () => () => undefined,
    intervalMs: 3_000,
  });

  controller.start();
  await Promise.resolve();
  controller.pause();
  controller.refresh();
  await Promise.resolve();
  assert.equal(loadCount, 1);
  controller.dispose();
});
