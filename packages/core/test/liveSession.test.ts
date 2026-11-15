/** LiveSession wire behavior against a fake socket, without network credentials or audio hardware. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveSession, type Delegation, type LiveHandlers } from '../src/voice/live/LiveSession.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

const started = { type: 'session.started', session: { id: 'live_1' } };
const heard = (delta: string, start: number) => ({
  type: 'session.input_transcript.delta', delta, start_ms: start, end_ms: start + 200,
});
const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

function make(overrides: Partial<ConstructorParameters<typeof LiveSession>[0]> = {}) {
  const socket = new FakeRealtimeSocket();
  let url = '';
  let headers: Record<string, string> = {};
  const session = new LiveSession({
    url: 'wss://voice.test/live',
    instructions: 'be brief',
    voice: 'marin',
    authorization: async () => 'secret-token',
    socketFactory: (u, h) => {
      url = u;
      headers = h;
      return socket;
    },
    settleMs: 5,
    maxSettleMs: 60,
    ...overrides,
  });
  return { session, socket, wire: () => ({ url, headers }) };
}

async function live(handlers: LiveHandlers = {}, overrides = {}) {
  const made = make(overrides);
  const connecting = made.session.connect(handlers);
  await tick(1);
  made.socket.open();
  await tick(1);
  made.socket.emit(started);
  await connecting;
  return made;
}

test('a late open callback after cancellation cannot send on the closed socket', async () => {
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({ url: 'wss://voice.test/live', instructions: '', voice: 'marin', authorization: async () => 'old', socketFactory: () => socket });
  const connecting = session.connect({});
  const rejected = assert.rejects(connecting, /closed|cancel/i);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await session.close();
  assert.doesNotThrow(() => socket.open());
  socket.emit({ type: 'session.started', session: { id: 'late' } });
  await rejected;
  assert.equal(session.state, 'closed');
  assert.deepEqual(socket.sentFrames(), []);
});

test('connect opens the live endpoint with the credential, sends session.start, and is live once started', async () => {
  const { session, socket, wire } = make();
  const states: string[] = [];
  const connecting = session.connect({ onState: (s) => states.push(s) });
  await tick(1);
  socket.open();
  await tick(1);
  assert.equal(session.state, 'connecting', 'not live until the service says started');
  const start = socket.sentFrames()[0];
  assert.equal(start.type, 'session.start');
  assert.equal(start.session.delegation.type, 'client');
  assert.equal(wire().url, 'wss://voice.test/live');
  assert.equal(start.session.model, 'gemini-3.8-live');
  assert.equal(wire().headers.Authorization, 'Bearer secret-token');
  socket.emit(started);
  await connecting;
  assert.equal(session.state, 'live');
  assert.deepEqual(states, ['connecting', 'live']);
});

test('the credential is never sent as a frame', async () => {
  const { socket } = await live();
  for (const frame of socket.sent) assert.doesNotMatch(frame, /secret-token/);
});

test('an absent endpoint fails before reading or transmitting a credential', async () => {
  let reads = 0;
  const { session, wire } = make({ url: '', authorization: async () => { reads += 1; return 'secret'; } });
  await assert.rejects(session.connect({}), /not configured/);
  assert.equal(reads, 0);
  assert.equal(wire().url, '');
  assert.equal(session.state, 'error');
});

test('a refusal before start rejects with the service reason, not a vague failure', async () => {
  const { session, socket } = make();
  const errors: string[] = [];
  const connecting = session.connect({ onError: (e) => errors.push(`${e.code}:${e.fatal}`) });
  await tick(1);
  socket.open();
  socket.emit({ type: 'error', error: { code: 'unknown_parameter', message: 'Unknown parameter: session.voice', client_event_id: 'start' } });
  await assert.rejects(connecting, /Unknown parameter/);
  assert.equal(session.state, 'error');
  assert.deepEqual(errors, ['unknown_parameter:true']);
});

test('a failed credential lookup rejects and ends in error without opening a socket', async () => {
  const { session, wire } = make({ authorization: async () => { throw new Error('signed out'); } });
  await assert.rejects(session.connect({}), /signed out/);
  assert.equal(session.state, 'error');
  assert.equal(wire().url, '');
});

test('the socket closing before start rejects', async () => {
  const { session, socket } = make();
  const connecting = session.connect({});
  await tick(1);
  socket.open();
  socket.close();
  await assert.rejects(connecting, /closed before it started/);
});

test('audio in is framed, audio out is handed on, and neither works until live', async () => {
  const audio: Buffer[] = [];
  const idle = make();
  assert.equal(idle.session.sendAudio(Buffer.from([1])), false);
  assert.equal(idle.socket.sent.length, 0);
  const { session, socket } = await live({ onAudio: (pcm) => audio.push(pcm) });
  assert.equal(session.sendAudio(Buffer.from([1, 2])), true);
  const frame = socket.sentFrames().at(-1);
  assert.deepEqual(frame, { type: 'session.input_audio.append', audio: Buffer.from([1, 2]).toString('base64') });
  socket.emit({ type: 'session.output_audio.delta', delta: Buffer.from([5, 6]).toString('base64') });
  assert.deepEqual(audio, [Buffer.from([5, 6])]);
});

test('audio reports failure without adding to a socket that is far behind', async () => {
  const { session, socket } = await live();
  socket.bufferedAmount = 2 * 1024 * 1024;
  const before = socket.sent.length;
  assert.equal(session.sendAudio(Buffer.from([1])), false);
  assert.equal(socket.sent.length, before);
});

test('a failed socket write reports failure without throwing across the audio callback', async () => {
  const { session, socket } = await live();
  socket.send = () => { throw new Error('closed during write'); };
  assert.equal(session.sendAudio(Buffer.from([1, 2])), false);
});

test('transcripts reach the handler and the ledger', async () => {
  const lines: string[] = [];
  const { session, socket } = await live({ onTranscript: (role, text) => lines.push(`${role}:${text}`) });
  socket.emit(heard(' Hey', 0));
  socket.emit({ type: 'session.output_transcript.delta', delta: 'Hi', start_ms: 400, end_ms: 600 });
  assert.deepEqual(lines, ['user: Hey', 'assistant:Hi']);
  assert.deepEqual(session.ledger.recent(), ['user: Hey', 'assistant: Hi']);
});

test('a delegation is handed on with the words spoken, after the last of them is transcribed', async () => {
  const got: Delegation[] = [];
  const { socket } = await live({ onDelegation: (d) => got.push(d) });
  socket.emit(heard(' check', 0));
  socket.emit(heard(' my files', 200));
  // The service decides to delegate while the final words are still being transcribed.
  socket.emit({ type: 'session.delegation.created', offset_ms: 600, delegation: { id: 'item_1', target: 'client' } });
  await tick(25);
  assert.equal(got.length, 0, 'must wait: the transcript has not reached the offset');
  socket.emit(heard(' now', 400));
  await tick(40);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.id, 'item_1');
  assert.equal(got[0]!.offsetMs, 600);
  assert.equal(got[0]!.request, 'check my files now');
  assert.deepEqual(got[0]!.context, ['user: check my files now']);
});

test('a delegation whose words never arrive is still handed on, empty, after the wait limit', async () => {
  const got: Delegation[] = [];
  const { socket } = await live({ onDelegation: (d) => got.push(d) });
  socket.emit({ type: 'session.delegation.created', offset_ms: 9000, delegation: { id: 'item_2', target: 'client' } });
  await tick(120);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.request, '');
});

test('two delegations in a row each get only their own words', async () => {
  const got: Delegation[] = [];
  const { socket } = await live({ onDelegation: (d) => got.push(d) });
  socket.emit(heard(' first', 0));
  socket.emit({ type: 'session.delegation.created', offset_ms: 200, delegation: { id: 'a', target: 'client' } });
  await tick(40);
  socket.emit(heard(' second', 1000));
  socket.emit({ type: 'session.delegation.created', offset_ms: 1200, delegation: { id: 'b', target: 'client' } });
  await tick(40);
  assert.deepEqual(got.map((d) => [d.id, d.request]), [['a', 'first'], ['b', 'second']]);
});

test('commentary, thinking and instructions go out with the delegation id and unique event ids', async () => {
  const { session, socket } = await live();
  session.append('thinking', 'item_1', '');
  void session.speak('item_1', 'There are twelve files.');
  session.append('instructions', null, 'Stay brief.');
  const frames = socket.sentFrames().slice(1);
  assert.deepEqual(frames.map((f) => [f.type, f.delegation_id, f.content]), [
    ['session.thinking.append', 'item_1', ''],
    ['session.commentary.append', 'item_1', 'There are twelve files.'],
    ['session.instructions.append', null, 'Stay brief.'],
  ]);
  assert.equal(new Set(frames.map((f) => f.event_id)).size, 3);
});

test('a long result is split into appends the service accepts, in order', async () => {
  const { session, socket } = await live();
  const result = 'Everything passed and the files were written. '.repeat(80).trim();
  void session.speak('item_1', result);
  // Each chunk waits for the service's answer before the next is sent.
  for (let answered = 0; answered < 20; answered += 1) {
    const frames = socket.sentFrames().filter((f) => f.type === 'session.commentary.append');
    if (frames.length <= answered) break;
    socket.emit({ type: 'session.commentary.appended', client_event_id: frames[answered].event_id });
    await tick(2);
  }
  const sent = socket.sentFrames().slice(1).map((f) => f.content as string);
  assert.ok(sent.length > 1);
  for (const content of sent) assert.ok(content.length <= 1200);
  assert.equal(sent.join(' ').replace(/\s+/g, ' '), result);
});

test('mute and unmute control the microphone only', async () => {
  const { session, socket } = await live();
  session.mute();
  session.unmute();
  assert.deepEqual(socket.sentFrames().slice(1).map((f) => f.type), ['session.input_audio.mute', 'session.input_audio.unmute']);
});

test('a rejected command is reported and leaves the call up', async () => {
  const errors: string[] = [];
  const { session, socket } = await live({ onError: (e) => errors.push(`${e.code}:${e.fatal}`) });
  socket.emit({ type: 'error', error: { code: 'invalid_delegation', message: 'x', client_event_id: 'exec_0' } });
  assert.deepEqual(errors, ['invalid_delegation:false']);
  assert.equal(session.state, 'live');
});

test('usage is a snapshot and close returns the last one', async () => {
  const seen: number[] = [];
  const { session, socket } = await live({ onUsage: (s) => seen.push(s) });
  socket.emit({ type: 'session.usage.updated', usage: { seconds: 3 } });
  socket.emit({ type: 'session.usage.updated', usage: { seconds: 14 } });
  const closing = session.close();
  await tick(1);
  assert.equal(socket.sentFrames().at(-1).type, 'session.close');
  socket.emit({ type: 'session.closed', reason: 'close_requested' });
  assert.deepEqual(await closing, { usageSeconds: 14 });
  assert.deepEqual(seen, [3, 14]);
  assert.equal(session.state, 'closed');
  assert.ok(socket.closed);
});

test('the final usage on close wins over an older periodic one', async () => {
  const { session, socket } = await live();
  socket.emit({ type: 'session.usage.updated', usage: { seconds: 10 } });
  const closing = session.close();
  socket.emit({ type: 'session.closed', reason: 'close_requested', usage: { seconds: 15 } });
  assert.deepEqual(await closing, { usageSeconds: 15 });
});

test('close twice is safe and nothing is sent after it', async () => {
  const { session, socket } = await live();
  const first = session.close();
  socket.emit({ type: 'session.closed', reason: 'close_requested' });
  await first;
  await session.close();
  const count = socket.sent.length;
  session.sendAudio(Buffer.from([1]));
  void session.speak(null, 'late');
  assert.equal(socket.sent.length, count);
});

test('a line that drops without us hanging up is a fatal, reported error', async () => {
  const errors: string[] = [];
  const { session, socket } = await live({ onError: (e) => errors.push(`${e.code}:${e.fatal}`) });
  socket.close();
  assert.deepEqual(errors, ['connection_lost:true']);
  assert.equal(session.state, 'error');
});

test('closing a line that already dropped is immediate: there is nobody left to acknowledge', async () => {
  const { session, socket } = await live();
  socket.close();
  // The real socket ignores a write after it closed, and nothing ever answers it.
  socket.send = () => undefined;
  const started = Date.now();
  await session.close();
  assert.ok(Date.now() - started < 500, 'it must not wait out the grace period for an answer that cannot come');
  assert.equal(session.state, 'closed');
});

test('a delegation pending when the call ends is dropped, not delivered late', async () => {
  const got: Delegation[] = [];
  const { session, socket } = await live({ onDelegation: (d) => got.push(d) });
  socket.emit({ type: 'session.delegation.created', offset_ms: 9000, delegation: { id: 'item_9', target: 'client' } });
  const closing = session.close();
  socket.emit({ type: 'session.closed', reason: 'close_requested' });
  await closing;
  await tick(120);
  assert.equal(got.length, 0);
});
