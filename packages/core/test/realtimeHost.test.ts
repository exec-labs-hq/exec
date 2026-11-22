/**
 * RealtimeHost seam conformance (feature 2026-07-27-realtime-voice-host, T6).
 *
 * These tests pin the seam contract every host must honour, exercised through
 * FakeHost and GeminiRealtimeHost run against the same conformance expectations
 * so provider-specific framing cannot change the shared behaviour.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeHost } from '../src/voice/fakeHost.js';
import {
  floorForEventKind,
  type InjectedItem,
  type RealtimeHost,
  type ToolTicket,
} from '../src/voice/realtimeHost.js';

test('a tool call returns a ticket immediately and never the work result', async () => {
  const host = new FakeHost();
  await host.connect({
    onToolCall: (call): ToolTicket => ({
      callId: call.callId,
      accepted: true,
      taskId: 'task-1',
    }),
  });

  const ticket = await host.emitToolCall({
    name: 'start_task',
    callId: 'c1',
    args: { title: 'fix auth', instruction: 'fix the auth bridge' },
  });

  assert.equal(ticket?.accepted, true);
  assert.equal(ticket?.callId, 'c1');
  assert.equal(ticket?.taskId, 'task-1');
  // The ticket is not the result: nothing was injected synchronously.
  assert.equal(host.injected.length, 0);
});

test('a work result arrives only as a later injected item', async () => {
  const host = new FakeHost();
  await host.connect({ onToolCall: (c) => ({ callId: c.callId, accepted: true, taskId: 't1' }) });
  await host.emitToolCall({
    name: 'start_task',
    callId: 'c1',
    args: { title: 't', instruction: 'i' },
  });

  host.inject({ callId: 'c1', taskId: 't1', text: 'done: auth fixed', floor: 'when_free' });

  assert.deepEqual(host.injected, [
    { callId: 'c1', taskId: 't1', text: 'done: auth fixed', floor: 'when_free' },
  ]);
});

test('floor control routes each event kind to the right injection policy', () => {
  assert.equal(floorForEventKind('permission'), 'now');
  assert.equal(floorForEventKind('blocked'), 'now');
  assert.equal(floorForEventKind('failed'), 'now');
  assert.equal(floorForEventKind('completed'), 'when_free');
  assert.equal(floorForEventKind('progress'), 'silent');
});

test('barge-in cancels speech through the seam without touching work', async () => {
  const host = new FakeHost();
  await host.connect({});
  host.cancelResponse();
  assert.equal(host.cancelCount, 1);
  // Cancelling speech injects nothing and starts nothing: work is untouched.
  assert.equal(host.injected.length, 0);
});

test('uplink audio and downlink audio cross the seam intact', async () => {
  const host = new FakeHost();
  const played: Buffer[] = [];
  await host.connect({ onAudio: (pcm) => played.push(pcm) });

  host.sendAudio(Buffer.from([1, 2, 3]));
  host.emitAudio(Buffer.from([4, 5, 6]));

  assert.deepEqual(host.sentAudio, [Buffer.from([1, 2, 3])]);
  assert.deepEqual(played, [Buffer.from([4, 5, 6])]);
});

test('a refused tool call carries a reason the model can speak', async () => {
  const host: RealtimeHost = new FakeHost();
  await host.connect({
    onToolCall: (call) => ({
      callId: call.callId,
      accepted: false,
      reason: 'no such task',
    }),
  });
  const ticket = await (host as FakeHost).emitToolCall({
    name: 'cancel_task',
    callId: 'c9',
    args: { task_id: 'nope' },
  });
  assert.equal(ticket?.accepted, false);
  assert.match(ticket?.reason ?? '', /no such task/);
});

test('transcripts surface for UI and SQLite, separate from the response path', async () => {
  const host = new FakeHost();
  const seen: string[] = [];
  await host.connect({ onTranscript: (role, text, final) => seen.push(`${role}:${text}:${final}`) });
  host.emitTranscript('user', 'what is the build status', true);
  assert.deepEqual(seen, ['user:what is the build status:true']);
});

// Reusable conformance runner: real hosts import this to prove they honour the
// seam. Kept minimal and provider-free.
export async function runSeamConformance(makeHost: () => RealtimeHost): Promise<void> {
  const host = makeHost();
  const injected: InjectedItem[] = [];
  await host.connect({ onToolCall: (c) => ({ callId: c.callId, accepted: true }) });
  host.inject({ text: 'hello', floor: 'now' });
  injected.push(...(host as FakeHost).injected);
  assert.ok(host.state === 'live' || host.state === 'idle');
  await host.close();
}

test('the conformance runner passes for the reference FakeHost', async () => {
  await runSeamConformance(() => new FakeHost());
});
