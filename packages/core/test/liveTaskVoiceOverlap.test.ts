/**
 * Fail-before-fix: a task result was told to the voice the moment it arrived, even while the voice was
 * mid-sentence on something else (its answer to the person's question, say). The service speaks an
 * update as soon as it is sent, so it cut itself off mid-word and began the update: the voice "cracked".
 * The Narrator already waited for quiet; the task path did not. Results now wait for a quiet voice, and
 * results that piled up are told as one update, so the service never starts two replies back to back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlFrames, pcm, setup, startTask, tick } from './support/liveHarness.js';

const spokenUpdates = (socket: Parameters<typeof controlFrames>[0]) =>
  controlFrames(socket).filter((frame) => frame.type === 'session.commentary.append').map((frame) => frame.content as string);

async function liveCallWithTwoTasks() {
  const harness = setup();
  const { input, board } = harness;
  input.micOpened();
  await tick(30);
  input.micClosed();
  await tick(10);
  const socket = board.sockets[0]!;
  startTask(socket, 'a', 'first');
  startTask(socket, 'b', 'second');
  await tick(40);
  const speak = () => socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  return { ...harness, socket, speak };
}

test('a result that arrives while the voice is speaking waits until the voice is quiet', async () => {
  const { input, socket, speak } = await liveCallWithTwoTasks();
  speak();
  await tick(5);
  input.update('a', 'done', 'There are twelve files.');
  await tick(20);
  assert.deepEqual(spokenUpdates(socket), [], 'nothing is said over the voice that is still speaking');
  await tick(800);
  assert.deepEqual(spokenUpdates(socket), ['Update on the work you started: There are twelve files.']);
  await input.stop();
});

test('results that piled up while the voice spoke are told once, in the order they finished', async () => {
  const { input, socket, speak } = await liveCallWithTwoTasks();
  speak();
  await tick(5);
  input.update('a', 'done', 'First is done.');
  input.update('b', 'failed', 'Second could not run.');
  await tick(800);
  assert.deepEqual(spokenUpdates(socket), [
    "Update on the work you started: First is done. Another update: That didn't work. Second could not run.",
  ]);
  await input.stop();
});

test('with a quiet voice a result is told at once, as before', async () => {
  const { input, socket, speak } = await liveCallWithTwoTasks();
  speak(); // Finish the delegate acknowledgement requested by start_task before testing a quiet call.
  await tick(800);
  input.update('a', 'done', 'Done.');
  await tick(20);
  assert.deepEqual(spokenUpdates(socket), ['Update on the work you started: Done.']);
  await input.stop();
});
