/**
 * The API refuses a spoken update it has no room for and names it. These tests follow that refusal
 * to the owner of the update: the session reports exactly what was not accepted, a worker result is
 * offered again within a bound, and a lesson line is given up on at once.
 */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { LiveSession, type CommentaryOutcome } from '../src/voice/live/LiveSession.js';
import { Narrator } from '../src/voice/live/Narrator.js';
import { TaskVoice } from '../src/voice/live/TaskVoice.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import { controlFrames, pcm, setup, startTask, tick } from './support/liveHarness.js';

const tickMs = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const appends = (socket: FakeRealtimeSocket) => socket.sentFrames().filter((f) => f.type === 'session.commentary.append');
const ack = (socket: FakeRealtimeSocket, id: string) => socket.emit({ type: 'session.commentary.appended', client_event_id: id });
const refuse = (socket: FakeRealtimeSocket, id: string, code = 'commentary_queue_full') =>
  socket.emit({ type: 'error', error: { code, message: 'x', client_event_id: id } });

async function liveSession(onError: (code: string) => void = () => undefined) {
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({
    url: 'wss://voice.test/live', instructions: '', voice: null, authorization: async () => 'token', socketFactory: () => socket,
  });
  const connecting = session.connect({ onError: ({ code }) => onError(code) });
  await tickMs(1);
  socket.open();
  await tickMs(1);
  socket.emit({ type: 'session.started', session: { id: 's' } });
  await connecting;
  return { session, socket };
}

/** Three chunks: two of 1200 characters and a short tail. */
const THREE_CHUNKS = `${'First sentence here. '.repeat(57)}${'Second sentence here. '.repeat(54)}${'Third and last.'}`;

test('a refusal partway through names the text that was not accepted, and nothing after it is sent', async () => {
  const errors: string[] = [];
  const { session, socket } = await liveSession((code) => errors.push(code));
  let outcome: CommentaryOutcome | undefined;
  void session.speak(null, THREE_CHUNKS).then((o) => { outcome = o; });
  assert.equal(appends(socket).length, 1, 'chunks go one at a time');
  ack(socket, appends(socket)[0].event_id);
  await tickMs();
  assert.equal(appends(socket).length, 2);
  refuse(socket, appends(socket)[1].event_id);
  await tickMs();
  assert.equal(appends(socket).length, 2, 'a refused update is not sent further');
  assert.equal(outcome?.status, 'refused');
  const second = appends(socket)[1].content as string;
  assert.ok(outcome?.status === 'refused' && outcome.remaining.startsWith(second.slice(0, 40)) && outcome.remaining.endsWith('Third and last.'));
  assert.deepEqual(errors, [], 'a refused update is that update\'s outcome, not a failure of the call');
});

test('a refused last chunk is reported and a one-chunk update does not wait for another\'s answer', async () => {
  const { session, socket } = await liveSession();
  const outcomes: CommentaryOutcome[] = [];
  void session.speak(null, 'First.').then((o) => outcomes.push(o));
  void session.speak(null, 'Second.').then((o) => outcomes.push(o));
  assert.deepEqual(appends(socket).map((f) => f.content), ['First.', 'Second.'], 'both were sent before any answer');
  refuse(socket, appends(socket)[0].event_id);
  ack(socket, appends(socket)[1].event_id);
  await tickMs();
  assert.deepEqual(outcomes, [{ status: 'refused', remaining: 'First.', code: 'commentary_queue_full' }, { status: 'sent' }]);
});

test('an update still waiting when the call ends reports that the call ended', async () => {
  const { session, socket } = await liveSession();
  const outcome = session.speak(null, THREE_CHUNKS);
  assert.equal(appends(socket).length, 1);
  await session.close();
  assert.deepEqual(await outcome, { status: 'closed' });
  assert.equal(appends(socket).length, 1);
});

test('updates beyond a small backlog are refused locally, so a stuck line cannot grow a queue', async () => {
  const { session, socket } = await liveSession();
  void session.speak(null, THREE_CHUNKS); // holds the lane until answered
  const outcomes = await Promise.all(Array.from({ length: 40 }, (_, i) => Promise.race([
    session.speak(null, `Update ${i}.`),
    tickMs(5).then(() => ({ status: 'pending' as const })),
  ])));
  assert.ok(outcomes.filter((o) => o.status === 'refused').length >= 24);
  assert.ok(outcomes.every((o) => o.status !== 'refused' || o.code === 'client_backlog'));
  await session.close();
  void socket;
});

/** A TaskVoice wired as production wires it: giving back a reserve asks the voice to release held results at once. */
function taskVoiceRig(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: Array<{ content: string; resolve: (outcome: CommentaryOutcome) => void }> = [];
  const lost: string[] = [];
  const state = { reserved: false, talking: false };
  let token = 0;
  const floor = {
    open: true, speaking: false, pending: false,
    get responding() { return state.reserved; },
    expectVoice: () => { state.reserved = true; return ++token; },
    abandonExpected: () => { state.reserved = false; voice.release(); },
  };
  const voice: TaskVoice = new TaskVoice(
    { append: () => undefined, speak: (_id, content) => new Promise((resolve) => calls.push({ content, resolve })) },
    floor, () => state.talking, (reason) => lost.push(reason),
  );
  /** The API refuses call `index`, and the voice then finishes whatever it was doing. */
  const refuse = async (index: number, code = 'commentary_queue_full') => {
    calls[index]!.resolve({ status: 'refused', remaining: calls[index]!.content, code });
    for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
  };
  const coolOff = () => t.mock.timers.tick(2_000);
  return { voice, calls, lost, state, refuse, coolOff };
}

test('a result the queue had no room for gives back its reservation and is offered again after a cool-off', async (t) => {
  const { voice, calls, lost, state, refuse, coolOff } = taskVoiceRig(t);
  voice.append('commentary', 'd1', 'The build passed.');
  await refuse(0);
  assert.equal(state.reserved, false, 'the reserve for a reply that is not coming was released');
  voice.release();
  assert.equal(calls.length, 1, 'offered again at once, into a queue that is still full');
  coolOff();
  assert.deepEqual(calls.map((c) => c.content), ['The build passed.', 'The build passed.']);
  assert.deepEqual(lost, []);
  voice.clear();
});

test('a refused result keeps its place ahead of results that came in while it was waiting', async (t) => {
  const { voice, calls, state, refuse, coolOff } = taskVoiceRig(t);
  voice.append('commentary', 'd1', 'Older result.');
  state.talking = true;
  voice.append('commentary', 'd2', 'Newer result.');
  await refuse(0); // giving back the reserve must not tell the newer one first
  assert.equal(calls.length, 1);
  state.talking = false;
  coolOff();
  assert.deepEqual(calls.map((c) => c.content), ['Older result.', 'Older result.'], 'the newer result jumped the queue');
  voice.clear();
});

test('a result the API keeps refusing is given up on after three tries, and the host log says so', async (t) => {
  const { voice, calls, lost, refuse, coolOff } = taskVoiceRig(t);
  voice.append('commentary', 'd1', 'Result.');
  await refuse(0);
  coolOff();
  await refuse(1);
  coolOff();
  await refuse(2);
  coolOff();
  assert.equal(calls.length, 3, 'a fourth offer was made');
  assert.deepEqual(lost, ['retries_exhausted']);
});

test('a fresh result keeps its own retry allowance when it joins one that was refused before', async (t) => {
  const { voice, calls, lost, refuse, coolOff } = taskVoiceRig(t);
  voice.append('commentary', 'old', 'Older result.');
  await refuse(0);
  coolOff(); // the older result is offered again (call 1)
  voice.append('commentary', 'new', 'Fresh result.'); // held: the voice is waiting on call 1
  await refuse(1); // refused twice now
  coolOff();
  assert.equal(calls[2]!.content, 'Older result.', 'told alone: the fresh result must not share its budget');
  await refuse(2); // a third refusal: given up on
  assert.deepEqual(lost, ['retries_exhausted']);
  // The fresh result was never refused, so it has the whole allowance to itself.
  const fresh = calls.findIndex((c) => c.content === 'Fresh result.');
  assert.ok(fresh > 2, 'the fresh result was never offered');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await refuse(fresh + attempt);
    coolOff();
    assert.equal(calls[fresh + attempt + 1]?.content, 'Fresh result.', `the fresh result lost an attempt it was owed (${attempt + 1})`);
  }
  await refuse(fresh + 2);
  assert.deepEqual(lost, ['retries_exhausted', 'retries_exhausted']);
  voice.clear();
});

test('results refused the same number of times are still told together', async (t) => {
  const { voice, calls, state, coolOff, refuse } = taskVoiceRig(t);
  state.talking = true;
  voice.append('commentary', 'a', 'First.');
  voice.append('commentary', 'b', 'Second.');
  state.talking = false;
  voice.release();
  assert.equal(calls[0]!.content, 'First. Another update: Second.');
  await refuse(0);
  coolOff();
  assert.equal(calls[1]!.content, 'First. Another update: Second.', 'a refused batch keeps its text, in order');
  voice.clear();
});

test('a refusal that retrying cannot cure is not retried', async (t) => {
  const { voice, calls, lost, refuse, coolOff } = taskVoiceRig(t);
  voice.append('commentary', 'd1', 'Result.');
  await refuse(0, 'append_too_long');
  coolOff();
  voice.release();
  assert.equal(calls.length, 1);
  assert.deepEqual(lost, ['refused']);
});

test('a lesson line the API had no room for is skipped now, not after the wait for audio', () => {
  const phases: string[] = [];
  let refused: () => void = () => undefined;
  const narrator = new Narrator({
    ask: (_text, onRefused) => { refused = onRefused; return true; },
    onPhase: (id, phase) => phases.push(`${id}:${phase}`),
    isSpeaking: () => false,
  });
  narrator.say('L:0', 'A loop repeats work.');
  assert.deepEqual(phases, []);
  refused();
  assert.deepEqual(phases, ['L:0:skipped']);
  narrator.cancel();
});

test('a line that waited for the person to stop speaking is asked for when they do', () => {
  const asked: string[] = [];
  let busy = true;
  const narrator = new Narrator({ ask: (text) => { asked.push(text); return true; }, onPhase: () => undefined, isSpeaking: () => busy });
  narrator.say('L:0', 'A loop repeats work.');
  narrator.floorReleased();
  assert.deepEqual(asked, [], 'asked while the person still had the floor');
  busy = false;
  narrator.floorReleased();
  assert.deepEqual(asked, ['A loop repeats work.']);
  narrator.cancel();
});

test('end to end: a refused worker result is spoken once the API has room, and the reply reserve is not stranded', async () => {
  const { input, engine, board } = setup({ lineEndQuietMs: 50 });
  board.acknowledgeUpdates = false;
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  startTask(socket, 'd1', 'open my notes');
  await tick(900);
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  await tick(900);
  input.update('d1', 'done', 'Your notes are open.');
  await tick(10);
  const first = appends(socket);
  assert.equal(first.length, 1);
  refuse(socket, first[0].event_id);
  await tick(10);
  // The reserve for the refused reply must not block the retry, which waits out a short cool-off.
  await tick(2_100);
  assert.deepEqual(controlFrames(socket).filter((f) => f.type === 'session.commentary.append').map((f) => f.content),
    ['Your notes are open.', 'Your notes are open.']);
  void engine;
});
