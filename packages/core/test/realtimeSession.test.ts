/**
 * Realtime session rollover (feature 2026-07-27-realtime-voice-host, T11).
 *
 * Proves: reconnect loses no live task state and makes no model call, lineage
 * chains correctly, and a long conversation rolls over repeatedly and cleanly.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeHost } from '../src/voice/fakeHost.js';
import {
  buildRolloverSnapshot,
  RealtimeSessionManager,
  type RealtimeSessionRecord,
  type RolloverState,
} from '../src/voice/realtime/session.js';

const state: RolloverState = {
  tasks: [
    { id: 't1', title: 'fix auth', state: 'running', phase: 'working', summary: 'editing bridge' },
    { id: 't2', title: 'old thing', state: 'completed', phase: 'done' },
    { id: 't3', title: 'deploy', state: 'waiting_for_permission', phase: 'blocked' },
  ],
  transcript: [
    { role: 'user', text: 'fix the auth bug' },
    { role: 'assistant', text: 'started that' },
  ],
};

test('the rollover snapshot keeps live tasks, drops terminal, is deterministic', () => {
  const a = buildRolloverSnapshot(state);
  const b = buildRolloverSnapshot(state);
  assert.equal(a, b, 'same state in, same string out');
  assert.match(a, /t1/);
  assert.match(a, /t3/);
  assert.doesNotMatch(a, /old thing/); // completed task omitted
  assert.match(a, /do not greet the user again/);
});

function manager(hosts: FakeHost[]) {
  const started: RealtimeSessionRecord[] = [];
  const ended: Array<{ id: string; reason: string }> = [];
  let n = 0;
  const mgr = new RealtimeSessionManager({
    makeHost: () => hosts[n] ?? (hosts[n] = new FakeHost()),
    loadState: () => state,
    onSessionStarted: (r) => started.push(r),
    onSessionEnded: (id, reason) => ended.push({ id, reason }),
    newId: () => `sess-${++n}`,
    now: () => 1000 + n,
    meta: { provider: 'openai', model: 'gpt-realtime', voice: 'ash', surface: 'console' },
  });
  return { mgr, started, ended };
}

test('reconnect mid-task loses no task state and makes no model call', async () => {
  const hosts = [new FakeHost(), new FakeHost()];
  const { mgr, started } = manager(hosts);
  await mgr.start({});
  await mgr.rollover('secret_expiry');

  // The successor was seeded with the live board and made zero inference calls.
  const successor = mgr.host as FakeHost;
  assert.equal(successor.seeded.length, 1);
  assert.match(successor.seeded[0], /t1/);
  assert.match(successor.seeded[0], /t3/);
  assert.equal(successor.injected.length, 0, 'no inject: seeding does not prompt');
  assert.equal(mgr.modelCallsDuringRollover, 0);

  // Lineage: the second session points at the first.
  assert.equal(started.length, 2);
  assert.equal(started[1].predecessorId, started[0].id);
});

test('a multi-hour conversation rolls over many times, chaining lineage cleanly', async () => {
  const hosts = Array.from({ length: 25 }, () => new FakeHost());
  const { mgr, started, ended } = manager(hosts);
  await mgr.start({});
  for (let i = 0; i < 24; i++) await mgr.rollover('context_limit');

  assert.equal(started.length, 25);
  // Every session except the first links to its immediate predecessor.
  for (let i = 1; i < started.length; i++) {
    assert.equal(started[i].predecessorId, started[i - 1].id);
  }
  assert.equal(ended.length, 24);
  assert.equal(mgr.modelCallsDuringRollover, 0);
});
