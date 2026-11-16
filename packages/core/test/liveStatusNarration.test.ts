/**
 * A progress note from the desktop reaches the API as a status the voice says in its own words, only
 * when nobody is talking, and is never held for later. These run the real LiveVoiceInput against fake sockets.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlFrames, pcm, setup, startTask, tick } from './support/liveHarness.js';

const kinds = (socket: Parameters<typeof controlFrames>[0], type: string) =>
  controlFrames(socket).filter((f) => f.type === type).map((f) => f.content as string);

async function workingCall() {
  const rig = setup();
  rig.input.micOpened(false);
  await tick(30);
  const socket = rig.board.sockets[0]!;
  startTask(socket, 'd1', 'check the CI logs');
  await tick(900); // the task is admitted
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') }); // the voice acknowledges it
  await tick(900); // and finishes
  return { ...rig, socket };
}

test('a status from the desktop reaches the API as a status, never as a spoken result', async () => {
  const { input, socket } = await workingCall();
  input.update('d1', 'status', 'The agent said: "I\'ll read the CI logs.". Latest step: Read ci.log.');
  await tick(20);
  assert.deepEqual(kinds(socket, 'session.status.append'), ['The agent said: "I\'ll read the CI logs.". Latest step: Read ci.log.']);
  assert.deepEqual(kinds(socket, 'session.commentary.append'), []);
});

// Wrong outcome: a note written while the person talked is said after they stop, about something already past.
test('a status sent while the person talks is dropped, not told when they stop', async () => {
  const { input, engine, socket } = await workingCall();
  engine.speechStart();
  input.update('d1', 'status', 'The agent is reading the CI logs.');
  await tick(20);
  engine.speechEnd();
  await tick(2_500);
  assert.deepEqual(kinds(socket, 'session.status.append'), []);
});

test('the result that follows a status is still told', async () => {
  const { input, socket } = await workingCall();
  input.update('d1', 'status', 'The agent is reading the CI logs.');
  input.update('d1', 'done', 'The auth test timed out.');
  await tick(20);
  assert.equal(kinds(socket, 'session.status.append').length, 1);
  assert.deepEqual(kinds(socket, 'session.commentary.append'), ['The auth test timed out.']);
});
