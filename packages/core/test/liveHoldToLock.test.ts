/** A held turn that locks hands-free (see `talkKeys.ts`) gives the voice back its floor. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pcm, setup, tick } from './support/liveHarness.js';

test('a held turn that locks hands-free lets the voice be heard while the microphone stays open', async () => {
  const { input, engine, board } = setup();
  input.micOpened();
  await tick(30);
  input.micOpened(false);
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  assert.equal(engine.played.length, 1, 'the voice is no longer held back by the released key');
  await input.stop();
});

test('speaking during the hold and locking hands-free preserves the voiced turn so thinking starts when speech ends', async () => {
  const thinking: boolean[] = [];
  const { input, engine } = setup({ onThinking: (v) => thinking.push(v) });
  input.micOpened(true);
  await tick(30);
  engine.speechStart();
  engine.mic(pcm(2000, 20));
  engine.mic(pcm(2000, 20));
  // Lock into hands-free mid-speech at the end of the 10-second hold:
  input.micOpened(false);
  // Speech continues after locking without re-gating, and ending speech enters thinking:
  engine.mic(pcm(2000, 20));
  engine.speechEnd();
  assert.deepEqual(thinking, [true], 'locking hands-free while speaking must not wipe the voiced turn');
  await input.stop();
});

test('speaking and pausing before the 10-second hold locks hands-free submits the voiced turn on lock', async () => {
  const thinking: boolean[] = [];
  const { input, engine } = setup({ onThinking: (v) => thinking.push(v) });
  input.micOpened(true);
  await tick(30);
  engine.speechStart();
  engine.mic(pcm(2000, 20));
  engine.mic(pcm(2000, 20));
  engine.speechEnd();
  assert.deepEqual(thinking, [], 'while push-to-talk is still held, thinking has not started yet');
  // The 10-second hold completes and locks hands-free:
  input.micOpened(false);
  assert.deepEqual(thinking, [true], 'locking hands-free after speaking submits the voiced turn');
  await input.stop();
});
