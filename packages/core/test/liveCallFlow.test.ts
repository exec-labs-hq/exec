/**
 * The whole voice call, wired the way production wires it (feature: exec-live).
 *
 *   microphone -> LiveSession -> delegation -> LiveCall -> backend -> commentary -> LiveSession -> speaker
 *
 * Only the two ends are fake: the socket and the backend. Everything between is real, so a change
 * to any seam (framing, words captured, task rules, what is sent back) fails here, not in a demo.
 * `liveSmoke.test.ts` covers the same path against the real service when a key is present.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveCall, type BackendEvent, type DelegationBackend } from '../src/voice/live/LiveCall.js';
import { LiveSession } from '../src/voice/live/LiveSession.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const heard = (delta: string, start: number) => ({
  type: 'session.input_transcript.delta', delta, start_ms: start, end_ms: start + 200,
});
const asks = (id: string, offset: number) => ({
  type: 'session.delegation.created', offset_ms: offset, delegation: { id, target: 'client' },
});

async function call(backend: DelegationBackend) {
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({
    url: 'wss://voice.test/live',
    instructions: 'be brief', voice: 'marin', authorization: async () => 'token',
    socketFactory: () => socket, settleMs: 5, maxSettleMs: 60,
  });
  const live = new LiveCall(session, backend);
  const connecting = session.connect({ onDelegation: (d) => live.handle(d) });
  await tick(1);
  socket.open();
  await tick(1);
  socket.emit({ type: 'session.started', session: { id: 'live_1' } });
  await connecting;
  /** Everything sent back to the voice model after the start frame. */
  const sent = () => socket.sentFrames().slice(1).filter((f) => f.type !== 'session.input_audio.append');
  return { session, socket, live, sent };
}

test('a spoken request reaches the backend as words, and only its verified result is spoken back', async () => {
  const seen: string[] = [];
  const { session, socket, live, sent } = await call({
    async *run(task): AsyncGenerator<BackendEvent> {
      seen.push(task.request);
      yield { type: 'progress', text: 'Reading the folder.' };
      yield { type: 'done', text: 'There are twelve files.' };
    },
  });

  session.sendAudio(Buffer.from([1, 2, 3]));
  socket.emit(heard(' how many', 0));
  socket.emit(heard(' files', 200));
  socket.emit(asks('item_1', 400));
  await tick(60);
  await live.whenIdle();

  assert.deepEqual(seen, ['how many files']);
  assert.deepEqual(sent().map((f) => [f.type, f.delegation_id, f.content]), [
    ['session.thinking.append', 'item_1', 'Reading the folder.'],
    ['session.commentary.append', 'item_1', 'There are twelve files.'],
  ]);
  const close = session.close();
  socket.emit({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 9 } });
  assert.deepEqual(await close, { usageSeconds: 9 });
});

test('a backend that breaks is told plainly, the call stays up, and the next request still works', async () => {
  let turn = 0;
  const { session, socket, live, sent } = await call({
    async *run(): AsyncGenerator<BackendEvent> {
      turn += 1;
      if (turn === 1) throw new Error('ECONNRESET /Users/someone/private');
      yield { type: 'done', text: 'Done.' };
    },
  });

  socket.emit(heard(' first', 0));
  socket.emit(asks('a', 200));
  await tick(60);
  await live.whenIdle();
  socket.emit(heard(' second', 1000));
  socket.emit(asks('b', 1200));
  await tick(60);
  await live.whenIdle();

  assert.equal(session.state, 'live');
  assert.deepEqual(sent().map((f) => [f.delegation_id, f.content]), [
    ['a', "I couldn't finish that. Nothing was changed that I know of."],
    ['b', 'Done.'],
  ]);
  assert.doesNotMatch(JSON.stringify(sent()), /ECONNRESET|private/);
});

test('two requests at once are answered independently, each to its own delegation', async () => {
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
  const { socket, live, sent } = await call({
    async *run(task): AsyncGenerator<BackendEvent> {
      if (task.request === 'slow') await slow;
      yield { type: 'done', text: `${task.request} finished` };
    },
  });

  socket.emit(heard('slow', 0));
  socket.emit(asks('s', 200));
  await tick(60);
  socket.emit(heard('fast', 1000));
  socket.emit(asks('f', 1200));
  await tick(60);
  assert.deepEqual(sent().map((f) => [f.delegation_id, f.content]), [['f', 'fast finished']]);
  releaseSlow();
  await live.whenIdle();
  assert.deepEqual(sent().map((f) => f.delegation_id), ['f', 's']);
});

test('hanging up mid-task stops the work and nothing is said afterwards', async () => {
  let stopped = false;
  const { session, socket, live, sent } = await call({
    async *run(_task, signal): AsyncGenerator<BackendEvent> {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      stopped = true;
      yield { type: 'done', text: 'too late' };
    },
  });

  socket.emit(heard('long job', 0));
  socket.emit(asks('x', 200));
  await tick(60);
  assert.equal(live.activeCount, 1);

  live.cancelAll();
  const close = session.close();
  socket.emit({ type: 'session.closed', reason: 'close_requested' });
  await close;
  await live.whenIdle();

  assert.equal(stopped, true, 'the backend was told to stop');
  assert.deepEqual(sent().filter((f) => f.type === 'session.commentary.append'), []);
});

test('a line that drops mid-call is reported once and the call is not silently alive', async () => {
  const errors: string[] = [];
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({
    url: 'wss://voice.test/live',
    instructions: 'x', voice: null, authorization: async () => 'token', socketFactory: () => socket,
  });
  const connecting = session.connect({ onError: (e) => errors.push(`${e.code}:${e.fatal}`) });
  await tick(1);
  socket.open();
  await tick(1);
  socket.emit({ type: 'session.started', session: { id: 'live_1' } });
  await connecting;

  socket.close();

  assert.deepEqual(errors, ['connection_lost:true']);
  assert.equal(session.state, 'error');
  session.sendAudio(Buffer.from([1]));
  assert.equal(socket.sentFrames().filter((f) => f.type === 'session.input_audio.append').length, 0);
});
