/**
 * LiveVoiceInput lifecycle (feature: exec-live): when it dials, what it buffers, how it ends a turn,
 * hangs up and recovers. Fake sockets and a fake audio engine.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audioFrames, pcm, setup, startTask, tick } from './support/liveHarness.js';

test('nothing is dialled and no audio leaves until the person starts talking', async () => {
  const { input, engine, board } = setup();
  engine.mic(pcm(8000));
  await tick(30);
  assert.equal(board.dials(), 0);
  await input.stop();
});

test('audio from before the person pressed the key is never sent once a call opens', async () => {
  const { input, engine, board } = setup();
  engine.mic(pcm(7777));
  input.micOpened();
  engine.mic(pcm(1111));
  await tick(40);
  const levels = audioFrames(board.sockets[0]!).map((f) => Buffer.from(f.audio as string, 'base64').readInt16LE(0));
  assert.deepEqual(levels, [1111]);
});

test('the call goes through the Exec relay with the person\'s sign-in, never to the provider directly', async () => {
  const { input, board } = setup();
  input.micOpened();
  await tick(30);
  assert.deepEqual(board.urls, ['wss://api.example/v1/voice/live']);
  assert.equal(board.sockets[0]!.sentFrames()[0].type, 'session.start');
  await input.stop();
});

test('words spoken while the call connects are not lost, and arrive in order', async () => {
  const { input, engine, board } = setup();
  input.micOpened();
  engine.mic(pcm(1000));
  engine.mic(pcm(2000));
  engine.mic(pcm(3000));
  await tick(40);
  const levels = audioFrames(board.sockets[0]!).slice(0, 3).map((f) =>
    Buffer.from(f.audio as string, 'base64').readInt16LE(0));
  assert.deepEqual(levels, [1000, 2000, 3000]);
  engine.mic(pcm(4000));
  assert.equal(audioFrames(board.sockets[0]!).length >= 4, true, 'live audio flows once connected');
  await input.stop();
});

test('only the most recent seconds are kept while connecting', async () => {
  const { input, engine, board } = setup({ preBufferMs: 300 });
  input.micOpened();
  for (let level = 1; level <= 6; level += 1) engine.mic(pcm(level * 100));
  await tick(40);
  const kept = audioFrames(board.sockets[0]!).map((f) => Buffer.from(f.audio as string, 'base64').readInt16LE(0));
  assert.deepEqual(kept.slice(0, 3), [400, 500, 600]);
  await input.stop();
});

test('letting go sends silence so the service ends the turn', async () => {
  const { input, board } = setup();
  input.micOpened();
  await tick(30);
  const before = audioFrames(board.sockets[0]!).length;
  input.micClosed();
  const tail = audioFrames(board.sockets[0]!).slice(before);
  assert.equal(tail.length, 3);
  for (const frame of tail) assert.equal(Buffer.from(frame.audio as string, 'base64').every((b) => b === 0), true);
  await input.stop();
});

test('letting go before the call connects still ends the turn once it does', async () => {
  const { input, engine, board } = setup();
  input.micOpened();
  engine.mic(pcm(5000));
  input.micClosed();
  await tick(40);
  const frames = audioFrames(board.sockets[0]!);
  assert.equal(frames.length, 1 + 3, 'the buffered speech, then the silence tail');
  await input.stop();
});

test('an idle call is hung up and its voice time is reported', async () => {
  const { input, board, events } = setup({ idleMs: 60 });
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(200);
  assert.equal(board.sockets[0]!.closed, true);
  assert.deepEqual(events.filter((e) => e.startsWith('ended')), ['ended:idle:7']);
  await input.stop();
});

test('a call is not hung up while work is still running', async () => {
  const { input, board, events } = setup({ idleMs: 60 });
  input.micOpened();
  await tick(30);
  const socket = board.sockets[0]!;
  startTask(socket, 'd', 'long job');
  input.micClosed();
  await tick(250);
  assert.equal(board.sockets[0]!.closed, false);
  input.update('d', 'done', 'Finished.');
  await tick(250);
  assert.deepEqual(events.filter((e) => e.startsWith('ended')), ['ended:idle:7']);
  await input.stop();
});

test('after an idle hang-up the next press dials again', async () => {
  const { input, board } = setup({ idleMs: 50 });
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(200);
  input.micOpened();
  await tick(40);
  assert.equal(board.dials(), 2);
  await input.stop();
});

test('a dropped line is redialled at once when the person is mid-sentence', async () => {
  const { input, board, events } = setup();
  input.micOpened();
  await tick(30);
  board.sockets[0]!.close();
  await tick(60);
  assert.equal(board.dials(), 2);
  assert.deepEqual(events.filter((e) => e.startsWith('ended')), ['ended:connection_lost:0']);
  await input.stop();
});

test('a dropped line while idle is not redialled', async () => {
  const { input, board } = setup();
  input.micOpened();
  await tick(30);
  input.micClosed();
  board.sockets[0]!.close();
  await tick(60);
  assert.equal(board.dials(), 1);
  await input.stop();
});

test('when the service cannot be reached the person is told once and buffered speech is dropped', async () => {
  const { input, engine, board, events } = setup();
  board.failNext(2);
  input.micOpened();
  engine.mic(pcm(5000));
  await tick(60);
  assert.deepEqual(events.filter((e) => e === 'unavailable'), ['unavailable']);
  assert.equal(board.dials(), 2, 'one retry, then give up');
  engine.mic(pcm(5000));
  await tick(10);
  assert.equal(board.sockets.flatMap((s) => audioFrames(s)).length, 0, 'no audio is sent to a call that does not exist');
  await input.stop();
});

test('a first failure is retried and the person never hears about it', async () => {
  const { input, board, events } = setup();
  board.failNext(1);
  input.micOpened();
  await tick(60);
  assert.equal(board.dials(), 2);
  assert.equal(events.includes('unavailable'), false);
  assert.equal(events.includes('started:sess_1'), true);
  await input.stop();
});

test('stopping hangs up, stops the work, and ignores later audio', async () => {
  const { input, engine, board, events } = setup();
  input.micOpened();
  await tick(30);
  startTask(board.sockets[0]!, 'd', 'x');
  await tick(40);
  await input.stop();
  assert.deepEqual(events.filter((e) => e.startsWith('ended')), ['ended:stopped:7']);
  const sent = board.sockets[0]!.sent.length;
  engine.mic(pcm(5000));
  input.update('d', 'done', 'late');
  assert.equal(board.sockets[0]!.sent.length, sent);
});
