/**
 * Lesson lines through a whole call (feature: exec-live): asked for in the service's words, audible
 * when the voice is, over when it goes quiet, and never invented when there is no call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlFrames, heard, pcm, said, setup, tick } from './support/liveHarness.js';

const phases = () => {
  const log: Array<[string, string]> = [];
  return { log, onNarration: (id: string, phase: string) => log.push([id, phase]) };
};

test('with no call up a line is skipped and nothing is dialled', async () => {
  const { log, onNarration } = phases();
  const { input, board } = setup({ onNarration });
  input.narrate('s1', 'This side is B.');
  assert.deepEqual(log, [['s1', 'skipped']]);
  assert.equal(board.dials(), 0, 'a lesson never starts a paid call by itself');
});

test('a line is sent as itself, audible when the voice is loud, over when it is quiet', async () => {
  const { log, onNarration } = phases();
  const { input, engine, board } = setup({ onNarration });
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(5);
  input.narrate('s1', 'This side is "B".');
  const request = controlFrames(board.sockets[0]!).find((f) => f.type === 'session.commentary.append');
  assert.ok(request, 'the service is asked');
  assert.equal(request.delegation_id, null, 'it is about the call, not about a request');
  assert.equal(request.content, 'This side is "B".', 'the line itself: a wrapper around it was read aloud by the voice');
  assert.deepEqual(log, []);

  board.sockets[0]!.emit(said(' This side is "B".', 0));
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(0, 100).toString('base64') });
  assert.deepEqual(log, [], 'silence from the service is not speech');
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(8000, 100).toString('base64') });
  assert.deepEqual(log, [['s1', 'started']]);
  await tick(50);
  assert.deepEqual(log, [['s1', 'started']], 'a short pause is not the end of a line');
  await tick(150);
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'ended']]);
  assert.ok(engine.played.length > 0);
});

test('speaking over a line interrupts it and cuts the voice off', async () => {
  const { log, onNarration } = phases();
  const { input, engine, board } = setup({ onNarration });
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(5);
  input.narrate('s1', 'A long explanation.');
  board.sockets[0]!.emit(said(' A long explanation.', 0));
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(8000, 100).toString('base64') });
  input.micOpened(false); // A real interruption requires an open hands-free microphone.
  engine.speechStart();
  board.sockets[0]!.emit(heard(' Stop', 0));
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'interrupted']]);
  assert.equal(engine.flushes, 1);
});

test('hanging up skips a line that was waiting to be heard', async () => {
  const { log, onNarration } = phases();
  const { input, board } = setup({ onNarration });
  input.micOpened();
  await tick(30);
  input.narrate('s1', 'Soon.');
  void board;
  await input.endCall();
  assert.deepEqual(log, [['s1', 'skipped']]);
});

test('a lesson waits for a buffered reply and cannot claim that reply as its own narration', async () => {
  const { log, onNarration } = phases();
  const { input, engine, board } = setup({ onNarration, playoutBufferMs: 600 });
  try {
    input.micOpened(false);
    await tick(30);
    const socket = board.sockets[0]!;
    const audio = { type: 'session.output_audio.delta', delta: pcm(8000, 100).toString('base64') };
    socket.emit(audio);
    assert.equal(engine.played.length, 0, 'the existing reply is held for smooth playback');
    input.narrate('next', 'Explain the next step.');
    assert.equal(controlFrames(socket).filter((frame) => frame.type === 'session.commentary.append').length, 0,
      'a lesson cannot be requested on top of a reply waiting to play');
    for (let i = 0; i < 5; i += 1) socket.emit(audio);
    assert.deepEqual(log, [], 'the earlier reply becoming audible is not the lesson starting');
  } finally {
    await input.endCall();
  }
});

test('buffered silence does not make a lesson wait for a reply that is not speaking', async () => {
  const { input, board } = setup({ playoutBufferMs: 600 });
  try {
    input.micOpened(false);
    await tick(30);
    const socket = board.sockets[0]!;
    socket.emit({ type: 'session.output_audio.delta', delta: pcm(0, 100).toString('base64') });
    input.narrate('next', 'Explain the next step.');
    assert.equal(controlFrames(socket).filter((frame) => frame.type === 'session.commentary.append').length, 1);
  } finally {
    await input.endCall();
  }
});
