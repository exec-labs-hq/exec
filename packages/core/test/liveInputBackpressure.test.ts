import assert from 'node:assert/strict';
import test from 'node:test';
import { audioFrames, pcm, setup, tick } from './support/liveHarness.js';

test('an input queue that cannot accept speech fails visibly instead of losing the request', async () => {
  const { input, engine, board, events } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.bufferedAmount = 2 << 20;
  engine.mic(pcm(4000));
  await tick(20);
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
  assert.equal(socket.closed, true);
  const count = audioFrames(socket).length;
  socket.bufferedAmount = 0;
  engine.mic(pcm(5000));
  await tick(10);
  assert.equal(audioFrames(socket).length, count, 'partial capture cannot silently resume as a complete request');
  assert.equal(board.dials(), 1, 'lost speech needs an explicit retry');
  input.micClosed();
  input.micOpened(false);
  await tick(30);
  engine.mic(pcm(6000));
  assert.equal(board.dials(), 2);
  assert.equal(audioFrames(board.sockets[1]!).length, 1);
});

test('a refused silence tail cannot leave the closed turn pretending to be accepted', async () => {
  const thinking: boolean[] = [];
  const { input, engine, board, events } = setup({ onThinking: value => thinking.push(value) });
  input.micOpened(false);
  await tick(30);
  engine.mic(pcm(4000));
  board.sockets[0]!.bufferedAmount = 2 << 20;
  input.micClosed();
  await tick(20);
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
  assert.equal(thinking.at(-1), false);
  assert.equal(board.sockets[0]!.closed, true);
});

test('a provider refusal of input audio stops the partial request and reports it', async () => {
  const { input, engine, board, events } = setup();
  input.micOpened(false);
  await tick(30);
  engine.mic(pcm(4000));
  board.sockets[0]!.emit({ type: 'error', error: { code: 'input_audio_rate_limit_exceeded', message: 'input too fast' } });
  await tick(20);
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
  assert.equal(board.sockets[0]!.closed, true);
  engine.mic(pcm(5000));
  await tick(10);
  assert.equal(board.dials(), 1);
});

test('discarded pre-connect audio is not counted as audio accepted by the next call', async () => {
  let authorize: (token: string) => void = () => {};
  const ready = new Promise<string>(resolve => { authorize = resolve; });
  const diagnostics: string[] = [];
  const { input, engine } = setup({ authorization: () => ready, onDiagnostic: line => diagnostics.push(line) });
  input.micOpened(false);
  engine.mic(pcm(4000, 2000));
  const ended = input.endCall();
  authorize('test-only-token');
  await ended;
  input.micOpened(false);
  await tick(30);
  engine.mic(pcm(5000, 2000));
  await input.stop();
  assert.ok(diagnostics.some(line => /^audio accepted 2s,/.test(line)), diagnostics.join('\n'));
  assert.equal(diagnostics.some(line => /^audio accepted 4s,/.test(line)), false);
});

test('lost input is reported immediately even if closing stalls and the person retries', async () => {
  const { input, engine, board, events } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.send = () => undefined; // A stalled socket never acknowledges session.close.
  socket.bufferedAmount = 2 << 20;
  engine.mic(pcm(4000));
  input.micClosed();
  input.micOpened(false);
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
  socket.emit({ type: 'session.closed' });
  await tick(30);
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
});
