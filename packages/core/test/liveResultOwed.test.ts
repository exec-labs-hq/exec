/**
 * A worker's result is owed to the person, so the API keeps it when they speak over the voice; a
 * lesson line is not, and is dropped. The API can only tell them apart if the update says so.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveSession } from '../src/voice/live/LiveSession.js';
import { TaskVoice } from '../src/voice/live/TaskVoice.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

const wait = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

async function liveSession() {
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({
    url: 'wss://voice.test/live', instructions: '', voice: null, authorization: async () => 'token', socketFactory: () => socket,
  });
  const connecting = session.connect({ onError: () => undefined });
  await wait();
  socket.open();
  await wait();
  socket.emit({ type: 'session.started', session: { id: 's' } });
  await connecting;
  return { session, socket };
}

const appends = (socket: FakeRealtimeSocket) => socket.sentFrames().filter((f) => f.type === 'session.commentary.append');

test('an update is marked as a result only when the caller says it is one', async () => {
  const { session, socket } = await liveSession();
  void session.speak('d1', 'The project has twelve files.', true);
  void session.requestNarration('A loop repeats work.');
  assert.deepEqual(appends(socket).map((f) => [f.content, f.result]), [
    ['The project has twelve files.', true],
    ['A loop repeats work.', undefined],
  ]);
});

test('every chunk of a long result is marked, so none is dropped with a lesson line', async () => {
  const { session, socket } = await liveSession();
  const content = 'Everything passed and the files were written. '.repeat(80).trim();
  let complete = false;
  const sent = session.speak('d1', content, true).then((outcome) => {
    assert.equal(outcome.status, 'sent');
    complete = true;
  });
  for (let i = 0; !complete; i += 1) {
    const frame = appends(socket)[i];
    assert.ok(frame, `chunk ${i} must be sent after the previous acknowledgement`);
    assert.equal(frame.result, true);
    socket.emit({ type: 'session.commentary.appended', client_event_id: frame.event_id });
    await wait();
  }
  await sent;
  assert.ok(appends(socket).length >= 3, 'exercise the final chunk as well as the first two');
  assert.equal(appends(socket).map((frame) => frame.content).join(' '), content);
});

test('the voice tells the session a worker result is a result', () => {
  const sent: Array<[string | null, string, boolean | undefined]> = [];
  const floor = { open: true, speaking: false, pending: false, responding: false, expectVoice: () => 1, abandonExpected: () => undefined };
  const voice = new TaskVoice(
    { append: () => undefined, speak: (id, content, result) => { sent.push([id, content, result]); return new Promise(() => undefined); } },
    floor, () => false,
  );
  voice.append('commentary', 'd1', 'Done.');
  assert.deepEqual(sent, [['d1', 'Done.', true]]);
});
