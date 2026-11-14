/**
 * The client's voice detector tells the API when the person has the floor, before any word is
 * transcribed, and the client itself holds spoken updates while the person talks. These run the real
 * LiveVoiceInput against fake sockets.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlFrames, pcm, setup, speechFrames, startTask, tick } from './support/liveHarness.js';

const commentary = (socket: Parameters<typeof controlFrames>[0]) =>
  controlFrames(socket).filter((f) => f.type === 'session.commentary.append').map((f) => f.content as string);

test('hands-free speech is reported to the API as it starts and stops', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  engine.speechStart();
  engine.mic(pcm(8000));
  engine.speechEnd();
  assert.deepEqual(speechFrames(socket), [true, false]);
});

test('a held push-to-talk key is speech, and its end reaches the API before the input is muted', async () => {
  const { input, engine, board } = setup();
  input.micOpened(true);
  await tick(30);
  engine.mic(pcm(8000));
  input.micClosed();
  const types = board.sockets[0]!.sentFrames().map((f) => f.type as string)
    .filter((type) => type.includes('speech') || type.endsWith('.mute'));
  assert.deepEqual(types, ['session.input_audio.speech_started', 'session.input_audio.speech_stopped', 'session.input_audio.mute']);
});

test('speech that began before the call connected is reported once it is up', async () => {
  const { input, board } = setup();
  input.micOpened(true);
  await tick(30);
  assert.deepEqual(speechFrames(board.sockets[0]!), [true]);
});

test('a worker result waits while the person talks hands-free, and is told when they stop', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  startTask(socket, 'd1', 'open my notes');
  await tick(900); // the task is admitted
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') }); // the voice acknowledges it
  await tick(900); // and finishes
  engine.speechStart();
  input.update('d1', 'done', 'Your notes are open.');
  await tick(20);
  assert.deepEqual(commentary(socket), [], 'the result was spoken into the person\'s speech');
  engine.speechEnd();
  await tick(20);
  assert.deepEqual(commentary(socket), ['Your notes are open.']);
});

test('a lesson line waits while the person talks hands-free, then is asked for', async () => {
  const { input, engine, board } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  engine.speechStart();
  input.narrate('L:0', 'A loop repeats work.');
  await tick(20);
  assert.deepEqual(commentary(socket), []);
  engine.speechEnd();
  await tick(20);
  assert.deepEqual(commentary(socket), ['A loop repeats work.']);
});

test('an API that predates the speech signal costs nothing: it is not sent again', async () => {
  const errors: string[] = [];
  const { input, engine, board } = setup({ onDiagnostic: (line) => errors.push(line) });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  engine.speechStart();
  socket.emit({ type: 'error', error: { code: 'unsupported_event', message: 'That message is not supported.' } });
  engine.speechEnd();
  engine.speechStart();
  assert.deepEqual(speechFrames(socket), [true], 'the refused frame was repeated');
  assert.equal(board.dials(), 1, 'the refusal ended the call');
});

test('a second push-to-talk press unmutes the input before it claims the floor', async () => {
  const { input, engine, board } = setup();
  input.micOpened(true);
  await tick(30);
  engine.mic(pcm(8000));
  input.micClosed();
  const socket = board.sockets[0]!;
  const before = socket.sentFrames().length;
  input.micOpened(true);
  await tick(10);
  const controls = socket.sentFrames().slice(before).map((f) => f.type as string)
    .filter((type) => type === 'session.input_audio.unmute' || type === 'session.input_audio.speech_started');
  assert.deepEqual(controls, ['session.input_audio.unmute', 'session.input_audio.speech_started'],
    'the API ignores speech reported while the input is muted');
});
