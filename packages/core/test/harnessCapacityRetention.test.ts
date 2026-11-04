import assert from 'node:assert/strict';
import test from 'node:test';
import { bounded, fixture, response } from './pendingStartupFixture.js';

function assertCapacity(f: ReturnType<typeof fixture>, id: string): void {
  const result = response(f.frames, id);
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'capacity_exhausted');
  assert.equal(result.error?.retryable, true);
}

test('concurrent create and resume share the last physical slot', async () => {
  const f = fixture();
  f.release();
  try {
    const initial = Array.from({ length: 31 }, (_, index) => f.create(`loaded-${index}`));
    await bounded(Promise.all(initial.map(item => item.done)));
    const creating = f.create('last-create');
    const resuming = f.resume('last-resume');
    await bounded(Promise.all([creating.done, resuming.done]));
    const outcomes = [creating, resuming].map(item => response(f.frames, item.id));
    assert.equal(outcomes.filter(item => item.ok).length, 1);
    const refused = outcomes.find(item => !item.ok)!;
    assertCapacity(f, refused.id);
    assert.equal(f.calls.length, 32, 'only the winning attachment reaches the adapter');
    const winner = outcomes[0].ok ? 'last-create' : 'last-resume';
    const loser = outcomes[0].ok ? 'last-resume' : 'last-create';
    await bounded(f.close(winner).done);
    const retry = f.resume(loser);
    await bounded(retry.done);
    assert.equal(response(f.frames, retry.id).ok, true);
    assert.equal(f.calls.length, 33);
  } finally { await f.host.shutdown(); }
});

test('mixed pending creates and resumes consume all 32 slots before adapter startup', async () => {
  const f = fixture();
  const initial = Array.from({ length: 32 }, (_, index) => index % 2
    ? f.resume(`pending-${index}`) : f.create(`pending-${index}`));
  try {
    await f.entered;
    const overflow = f.resume('pending-overflow');
    await bounded(overflow.done);
    assertCapacity(f, overflow.id);
    assert.equal(f.calls.length, 1, 'the other physical reservations precede the adapter queue');
    f.release();
    await bounded(Promise.all(initial.map(item => item.done)));
    assert.equal(f.bound.length, 32);
    assert.ok(initial.every(item => response(f.frames, item.id).ok));
  } finally { f.release(); await f.host.shutdown(); }
});

test('failed cleanup keeps its slot until a confirmed close, then a refused resume can retry', async () => {
  const f = fixture();
  const retained = f.create('retained');
  await f.entered;
  const initial = Array.from({ length: 31 }, (_, index) => f.create(`other-${index}`));
  f.refuseClose();
  const close = f.close('retained');
  try {
    f.release();
    await bounded(Promise.all([retained.done, close.done, ...initial.map(item => item.done)]));
    assert.equal(response(f.frames, close.id).ok, false);
    assert.equal(f.bound.length, 31);
    const refused = f.resume('after-cleanup');
    await bounded(refused.done);
    assertCapacity(f, refused.id);
    assert.equal(f.calls.length, 32, 'the unconfirmed cleanup still owns the last slot');
    const confirmed = f.close('retained');
    await bounded(confirmed.done);
    assert.equal(response(f.frames, confirmed.id).ok, true);
    const retry = f.resume('after-cleanup');
    await bounded(retry.done);
    assert.equal(response(f.frames, retry.id).ok, true);
    assert.equal(f.calls.length, 33);
    assert.deepEqual(f.closed.slice(0, 2), ['retained', 'retained']);
  } finally { f.release(); await f.host.shutdown(); }
});
