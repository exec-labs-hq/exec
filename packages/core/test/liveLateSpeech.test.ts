/**
 * Late native VAD events after the microphone closed must not cut off or mute the reply.
 * Only a genuine open-microphone interruption takes the floor.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heard, pcm, setup, tick } from './support/liveHarness.js';

async function replying(overrides: Parameters<typeof setup>[0] = {}) {
  const rig = setup({ floorGraceMs: 40, ...overrides });
  rig.input.micOpened();
  await tick(30);
  rig.input.micClosed();
  await tick(5);
  const socket = rig.board.sockets[0]!;
  const out = () => socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  out();
  assert.equal(rig.engine.played.length, 1);
  return { ...rig, out };
}

test('a late speech start after the key was released does not flush or drop the reply', async () => {
  const { input, engine, out } = await replying();
  engine.speechStart();
  assert.equal(engine.flushes, 0, 'no flush');
  out();
  out();
  assert.equal(engine.played.length, 3, 'every chunk of the reply still plays');
  await input.stop();
});

test('a late speech end during the reply does not start a floor grace that drops chunks', async () => {
  const { input, engine, out } = await replying();
  engine.speechEnd();
  out();
  assert.equal(engine.played.length, 2, 'the next chunk plays immediately');
  await input.stop();
});

test('speaking over the reply with the microphone open still interrupts it', async () => {
  const { input, engine, board } = setup({ floorGraceMs: 40 });
  input.micOpened(false);
  await tick(30);
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  engine.speechStart();
  assert.equal(engine.flushes, 0, 'detected sound is still an unconfirmed candidate');
  board.sockets[0]!.emit(heard(' Stop', 0));
  assert.equal(engine.flushes, 1);
  await input.stop();
});
