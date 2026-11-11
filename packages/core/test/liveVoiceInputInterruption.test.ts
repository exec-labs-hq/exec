/** Regression from the physical music trace: acoustic activity alone must not discard a reply. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heard, pcm, setup, tick } from './support/liveHarness.js';

const audio = (level: number) => ({ type: 'session.output_audio.delta', delta: pcm(level).toString('base64') });

test('music-like native activity without recognized speech retains every reply packet', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.emit(audio(4000));
  engine.speechStart(); // Recorded Silero music false positive; the service transcribed no speech.
  for (let i = 0; i < 5; i += 1) socket.emit(audio(4100 + i));
  engine.speechEnd();
  for (let i = 0; i < 5; i += 1) socket.emit(audio(4200 + i));
  assert.equal(engine.flushes, 0, 'unconfirmed activity cannot irreversibly flush speech');
  assert.deepEqual(engine.played.map(b => Math.abs(b.readInt16LE(0))),
    [4000, 4100, 4101, 4102, 4103, 4104, 4200, 4201, 4202, 4203, 4204]);
});

test('recognized speech confirms one local interruption and the next reply remains playable', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  engine.mic(pcm(4000, 1000));
  socket.emit(audio(5000));
  engine.speechStart();
  assert.equal(engine.flushes, 0, 'wait for recognized speech, without raising VAD thresholds');
  socket.emit(heard(' Please stop', 1000));
  socket.emit(heard(' talking', 1200));
  assert.equal(engine.flushes, 1, 'the same turn must not flush twice');
  socket.emit(audio(5100));
  assert.equal(engine.played.length, 1, 'old reply remains excluded during actual speech');
  engine.speechEnd();
  await tick(5);
  socket.emit(audio(6000));
  assert.equal(engine.played.at(-1)?.readInt16LE(0), 6000);
});

test('late transcripts from an ended candidate cannot cut a new reply', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  engine.speechStart();
  engine.speechEnd();
  await tick(5);
  socket.emit(audio(5000));
  socket.emit(heard(' Previous turn', 0));
  assert.equal(engine.flushes, 0);
  assert.equal(engine.played.length, 1);
});

test('stale transcripts and bracketed sound annotations do not confirm a new candidate', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.emit(heard(' Earlier words', 0));
  engine.mic(pcm(4000, 2000));
  socket.emit(audio(5000));
  engine.speechStart();
  socket.emit(heard(' Earlier words', 0));
  socket.emit(heard(' [music', 2000));
  socket.emit(heard(' playing]', 2200));
  assert.equal(engine.flushes, 0);
  socket.emit(heard(' Stop', 2400));
  assert.equal(engine.flushes, 1);
});

test('push-to-talk retains immediate explicit interruption', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  board.sockets[0]!.emit(audio(5000));
  input.micOpened(true);
  assert.equal(engine.flushes, 1);
});
