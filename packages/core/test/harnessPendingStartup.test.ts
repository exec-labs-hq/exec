import assert from 'node:assert/strict';
import test from 'node:test';
import { bounded, fixture, response } from './pendingStartupFixture.js';

test('urgent close cancels admitted create and closes late ready before any binding', async () => {
  const f = fixture();
  const create = f.create('late');
  await f.entered;
  const close = f.close('late');
  let closeSettled = false;
  void close.done.then(() => { closeSettled = true; });
  await Promise.resolve();
  assert.equal(closeSettled, false);
  f.release();
  await bounded(Promise.all([create.done, close.done]));
  assert.equal(response(f.frames, create.id).ok, false);
  assert.equal(response(f.frames, close.id).ok, true);
  assert.deepEqual(f.bound, []);
  assert.deepEqual(f.closed, ['late']);
});

test('queued canceled startup never reaches adapter while unrelated startup finishes normally', async () => {
  const f = fixture();
  const first = f.create('first');
  await f.entered;
  const queued = f.create('queued');
  const close = f.close('queued');
  f.release();
  await bounded(Promise.all([first.done, queued.done, close.done]));
  assert.equal(response(f.frames, first.id).ok, true);
  assert.equal(response(f.frames, queued.id).ok, false);
  assert.equal(response(f.frames, close.id).ok, true);
  assert.deepEqual(f.calls, ['first']);
  assert.deepEqual(f.bound, ['first']);
  assert.deepEqual(f.closed, []);
  await f.host.shutdown();
});

test('late ready cleanup failure shares one actual attempt then permits one later explicit close retry', async () => {
  const f = fixture();
  f.refuseClose();
  const create = f.create('late-failed');
  await f.entered;
  const close = f.close('late-failed');
  f.release();
  await bounded(Promise.all([create.done, close.done]));
  assert.equal(response(f.frames, create.id).ok, false);
  assert.equal(response(f.frames, close.id).ok, false);
  assert.deepEqual(f.closed, ['late-failed']);
  assert.deepEqual(f.bound, []);
  const duplicate = f.create('late-failed');
  await bounded(duplicate.done);
  assert.equal(response(f.frames, duplicate.id).ok, false);
  assert.equal(f.calls.length, 1);
  const retry = f.close('late-failed');
  await bounded(retry.done);
  assert.equal(response(f.frames, retry.id).ok, true);
  assert.deepEqual(f.closed, ['late-failed', 'late-failed']);
  const next = f.create('late-failed');
  await bounded(next.done);
  assert.equal(response(f.frames, next.id).ok, true);
  await f.host.shutdown();
});

test('pending startup consumes the same maximum32 capacity before adapter-chain scheduling', async () => {
  const f = fixture();
  const admitted = Array.from({ length: 32 }, (_, index) => f.create(`pending-${index}`));
  await f.entered;
  const overflow = f.create('pending-overflow');
  await bounded(overflow.done);
  assert.equal(response(f.frames, overflow.id).ok, false);
  assert.equal(f.calls.length, 1);
  f.release();
  await bounded(Promise.all(admitted.map(item => item.done)));
  assert.equal(f.bound.length, 32);
  assert.ok(admitted.every(item => response(f.frames, item.id).ok));
  await f.host.shutdown();
});

test('a duplicate pending id is refused before it can invoke the adapter a second time', async () => {
  const f = fixture();
  const first = f.create('duplicate');
  await f.entered;
  const duplicate = f.create('duplicate');
  await bounded(duplicate.done);
  assert.equal(response(f.frames, duplicate.id).ok, false);
  f.release();
  await bounded(first.done);
  assert.deepEqual(f.calls, ['duplicate']);
  await f.host.shutdown();
});

test('shutdown cancels pending startup and cannot publish its later ready binding', async () => {
  const f = fixture();
  const create = f.create('shutdown');
  await f.entered;
  const shutdown = f.host.shutdown();
  f.release();
  await bounded(Promise.all([create.done, shutdown]));
  assert.equal(response(f.frames, create.id).ok, false);
  assert.deepEqual(f.bound, []);
  assert.deepEqual(f.closed, ['shutdown']);
});

test('admitted native resume has the same exact late-ready cancellation owner', async () => {
  const f = fixture();
  const resume = f.resume('resuming');
  await f.entered;
  const close = f.close('resuming');
  f.release();
  await bounded(Promise.all([resume.done, close.done]));
  assert.equal(response(f.frames, resume.id).ok, false);
  assert.equal(response(f.frames, close.id).ok, true);
  assert.deepEqual(f.bound, []);
  assert.deepEqual(f.closed, ['resuming']);
});

test('live identical resume remains reuse and unknown restart close remains acknowledged', async () => {
  const f = fixture();
  f.release();
  const create = f.create('live');
  await bounded(create.done);
  const resume = f.resume('live');
  await bounded(resume.done);
  const ready = response(f.frames, resume.id);
  assert.ok(ready.ok && ready.payload?.op === 'session.ready');
  assert.equal((ready.payload as { reused?: boolean }).reused, true);
  assert.deepEqual(f.calls, ['live']);
  const unknown = f.close('unknown-before-restart');
  await bounded(unknown.done);
  assert.equal(response(f.frames, unknown.id).ok, true);
  await f.host.shutdown();
});


test('a close queued at binding retirement never leaves the already-bound child routable', async () => {
  const f = fixture();
  f.release();
  let close: ReturnType<typeof f.close> | undefined;
  f.whenBound(id => { queueMicrotask(() => { close = f.close(id); }); });
  const create = f.create('close-at-bind');
  await bounded(create.done);
  assert.ok(close);
  await bounded(close.done);
  assert.equal(response(f.frames, close.id).ok, true);
  assert.deepEqual(f.closed, ['close-at-bind']);
  const send = f.request({ op: 'session.send', sessionId: 'close-at-bind', execTurnId: 'owned-turn', text: 'exact text' });
  await bounded(send.done);
  assert.equal(response(f.frames, send.id).ok, false);
  await f.host.shutdown();
});


test('a reentrant bound callback closes only the committed session owner', async () => {
  const f = fixture();
  f.release();
  let close: ReturnType<typeof f.close> | undefined;
  f.whenBound(id => { close = f.close(id); });
  const create = f.create('reentrant-close');
  await bounded(create.done);
  assert.ok(close);
  await bounded(close.done);
  assert.equal(response(f.frames, close.id).ok, true);
  assert.deepEqual(f.closed, ['reentrant-close']);
  const send = f.request({ op: 'session.send', sessionId: 'reentrant-close', execTurnId: 'owned-turn', text: 'exact text' });
  await bounded(send.done);
  assert.equal(response(f.frames, send.id).ok, false);
  await f.host.shutdown();
});


test('provisional startup failure adopts only cleanup and shares that failed attempt with waiting close', async () => {
  const f = fixture();
  f.failStartupCleanup();
  const create = f.create('provisional');
  await f.entered;
  const close = f.close('provisional');
  f.release();
  await bounded(Promise.all([create.done, close.done]));
  assert.equal(response(f.frames, create.id).ok, false);
  assert.equal(response(f.frames, close.id).ok, false);
  assert.deepEqual(f.bound, []);
  assert.deepEqual(f.closed, ['provisional']);
  assert.ok(!JSON.stringify(f.cleanupErrors[0]).includes('cleanupSession'));
  assert.ok(!JSON.stringify(f.cleanupErrors[0]).includes('cleanupAttempt'));
  const duplicate = f.create('provisional');
  await bounded(duplicate.done);
  assert.equal(response(f.frames, duplicate.id).ok, false);
  const retry = f.close('provisional');
  await bounded(retry.done);
  assert.equal(response(f.frames, retry.id).ok, true);
  assert.deepEqual(f.closed, ['provisional', 'provisional']);
  await f.host.shutdown();
});

test('failed provisional cleanup stays within the combined32 startup/live capacity until exact retry', async () => {
  const f = fixture();
  f.failStartupCleanup();
  const failed = f.create('owned-provisional');
  f.release();
  await bounded(failed.done);
  assert.equal(response(f.frames, failed.id).ok, false);
  const admitted = Array.from({ length: 31 }, (_, index) => f.create(`live-${index}`));
  await bounded(Promise.all(admitted.map(item => item.done)));
  const overflow = f.create('overflow-with-owned-provisional');
  await bounded(overflow.done);
  assert.equal(response(f.frames, overflow.id).ok, false);
  assert.equal(f.bound.length, 31);
  const close = f.close('owned-provisional');
  await bounded(close.done);
  assert.equal(response(f.frames, close.id).ok, true);
  const replacement = f.create('replacement-after-cleanup');
  await bounded(replacement.done);
  assert.equal(response(f.frames, replacement.id).ok, true);
  await f.host.shutdown();
});
