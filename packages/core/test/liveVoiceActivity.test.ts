/**
 * Truthful voice activity: Thinking follows a validated turn handed to the service and work still
 * pending, and ends on audible speech, interruption, failure or hang-up. Never on a bare key tap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pcm, setup, startTask, tick } from './support/liveHarness.js';

function withActivity(overrides: Parameters<typeof setup>[0] = {}) {
  const thinking: boolean[] = [];
  const rig = setup({ onThinking: (value) => thinking.push(value), ...overrides });
  const out = (level: number) => rig.board.sockets[0]!.emit({
    type: 'session.output_audio.delta', delta: pcm(level).toString('base64'),
  });
  return { ...rig, thinking, out };
}

test('an empty tap or silent hold never shows Thinking', async () => {
  const { input, engine, thinking } = withActivity();
  input.micOpened();
  await tick(30);
  engine.mic(pcm(0));
  engine.mic(pcm(0));
  input.micClosed();
  await tick(30);
  assert.deepEqual(thinking, []);
  await input.stop();
});

test('push-to-talk speech shows Thinking once the key is released, until the voice is audible', async () => {
  const { input, engine, thinking, out, events } = withActivity();
  input.micOpened();
  await tick(30);
  engine.mic(pcm(8000));
  input.micClosed();
  assert.deepEqual(thinking, [true]);
  out(9000);
  assert.deepEqual(thinking, [true, false]);
  assert.equal(events.includes('speaking'), true);
  await input.stop();
});

test('quiet audio from the service is not an answer, so Thinking continues', async () => {
  const { input, engine, thinking, out } = withActivity();
  input.micOpened();
  await tick(30);
  engine.mic(pcm(8000));
  input.micClosed();
  out(0);
  assert.deepEqual(thinking, [true]);
  await input.stop();
});

test('hands-free: a finished utterance is Thinking, and speaking again ends it', async () => {
  const { input, engine, thinking } = withActivity();
  input.micOpened(false);
  await tick(30);
  engine.speechStart();
  engine.mic(pcm(8000));
  assert.deepEqual(thinking, []);
  engine.speechEnd();
  assert.deepEqual(thinking, [true]);
  engine.speechStart();
  assert.deepEqual(thinking, [true, false]);
  await input.stop();
});

test('hands-free noise that never carried speech does not show Thinking', async () => {
  const { input, engine, thinking } = withActivity();
  input.micOpened(false);
  await tick(30);
  engine.speechStart();
  engine.mic(pcm(0));
  engine.speechEnd();
  assert.deepEqual(thinking, []);
  await input.stop();
});

test('work still pending shows Thinking between spoken lines, and ends when it is done and spoken', async () => {
  const { input, engine, board, thinking, out } = withActivity();
  input.micOpened();
  await tick(30);
  engine.mic(pcm(8000));
  input.micClosed();
  startTask(board.sockets[0]!, 't1', 'run the tests');
  await tick(40);
  out(9000);
  await tick(700);
  assert.deepEqual(thinking, [true, false, true], 'quiet again, but the task is still running');
  input.update('t1', 'done', 'All passed.');
  await tick(30);
  out(9000);
  await tick(700);
  assert.deepEqual(thinking, [true, false, true, false]);
  await input.stop();
});

test('a lost connection, a hang-up and a service error all end Thinking', async () => {
  const lost = withActivity();
  lost.input.micOpened();
  await tick(30);
  lost.engine.mic(pcm(8000));
  lost.input.micClosed();
  lost.board.sockets[0]!.close();
  await tick(30);
  assert.deepEqual(lost.thinking, [true, false]);
  await lost.input.stop();

  const hung = withActivity();
  hung.input.micOpened();
  await tick(30);
  hung.engine.mic(pcm(8000));
  hung.input.micClosed();
  await hung.input.endCall();
  assert.deepEqual(hung.thinking, [true, false]);

  const refused = withActivity();
  refused.input.micOpened();
  await tick(30);
  refused.engine.mic(pcm(8000));
  refused.input.micClosed();
  refused.board.sockets[0]!.emit({ type: 'error', error: { code: 'bad', message: 'no' } });
  assert.deepEqual(refused.thinking, [true, false]);
  await refused.input.stop();
});

test('a turn the service never answers stops claiming to think after the bound', async () => {
  const { input, engine, thinking } = withActivity({ thinkingTimeoutMs: 40 });
  input.micOpened();
  await tick(30);
  engine.mic(pcm(8000));
  input.micClosed();
  await tick(80);
  assert.deepEqual(thinking, [true, false]);
  await input.stop();
});
