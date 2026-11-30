/**
 * A screenshot the person drew on reaches the live voice in order with the audio, only while a call
 * is up, and a malformed or oversized one never gets past the host's front door.
 */
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VoxAccessTokenHolder } from '../src/voice-input/accessToken.js';
import { attachHostInput } from '../src/voice-input/hostInput.js';
import { parseHostToVoiceInput } from '../src/voice-input/protocol.js';
import { MAX_SCREEN_IMAGE_CHARS } from '../src/voice-input/screenImage.js';
import { liveInstructions } from '../src/voice/live/instructions.js';
import { PreBuffer } from '../src/voice/live/PreBuffer.js';
import { controlFrames, pcm, setup, tick } from './support/liveHarness.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64');
const message = (over: Record<string, unknown> = {}) => ({ t: 'screen_image', mime_type: 'image/jpeg', data: JPEG, ...over });

test('a screen image is accepted only as a bounded base64 JPEG with nothing extra', () => {
  assert.deepEqual(parseHostToVoiceInput(message()), message());
  for (const bad of [
    message({ data: '' }),
    message({ data: 'not base64!' }),
    message({ data: 'AAAA' }),
    message({ data: '/9j/AA' }),
    message({ data: '/9j/A==' }),
    message({ data: `/9j/${'A'.repeat(MAX_SCREEN_IMAGE_CHARS)}` }),
    message({ mime_type: 'image/png' }),
    message({ extra: 1 }),
    message({ data: 42 }),
  ]) assert.equal(parseHostToVoiceInput(bad), null);
  assert.notEqual(parseHostToVoiceInput(message({ data: `/9j/${'A'.repeat(MAX_SCREEN_IMAGE_CHARS - 4)}` })), null);
});

test('a screen image goes to the API as an image frame while the call is live', async () => {
  const rig = setup();
  rig.input.micOpened(false);
  await tick(30);
  const socket = rig.board.sockets[0]!;
  rig.input.screenImage(JPEG);
  await tick(20);
  const frames = controlFrames(socket).filter((f) => f.type === 'session.input_image.append');
  assert.deepEqual(frames.map((f) => f.image), [JPEG]);
});

// Wrong outcome: a picture held until a call opens would be shown against a different question.
test('a screen image with no call up is dropped, not held for the next call', async () => {
  const rig = setup();
  rig.input.screenImage(JPEG);
  rig.input.micOpened(false);
  await tick(30);
  const socket = rig.board.sockets[0]!;
  await tick(20);
  assert.deepEqual(controlFrames(socket).filter((f) => f.type === 'session.input_image.append'), []);
});

test('the voice can answer from a drawing or a selected crop for the current question', () => {
  const instructions = liveInstructions(null);
  assert.match(instructions, /draw on their screen/);
  assert.match(instructions, /belongs only to the question it came with/);
  assert.match(instructions, /glowing blue-purple drawing/);
  assert.match(instructions, /Select Area sends only the selected rectangle/);
  assert.match(instructions, /Answer from a current drawing or selected crop/);
  assert.doesNotMatch(instructions, /red drawing/);
});

test('a full input pacer queue or failed image write drops the screen image instead of killing the call', async () => {
  const { input, engine, board, events } = setup();
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  engine.mic(pcm(4000, 5_000)); // 40 chunks sent on burst credit, 10 audio chunks queued
  for (let i = 0; i < 123; i += 1) {
    engine.speechStart();
    engine.speechEnd();
  } // 10 + 246 = 256 queued chunks (MAX_QUEUED_CHUNKS)
  input.screenImage(JPEG);
  await tick(20);
  assert.equal(events.includes('unavailable'), false, 'an overflowed image must not kill the call');
  assert.equal(socket.closed, false);
  await tick(1_100);
  assert.deepEqual(controlFrames(socket).filter((f) => f.type === 'session.input_image.append'), []);

  const realSend = socket.send.bind(socket);
  let failNextImage = true;
  socket.send = (data: string) => {
    if (failNextImage && data.includes('session.input_image.append')) {
      failNextImage = false;
      throw new Error('transient image write error');
    }
    realSend(data);
  };
  input.screenImage(JPEG);
  await tick(20);
  assert.equal(events.includes('unavailable'), false, 'a failed image write must not trigger backpressure failure');
  assert.equal(socket.closed, false);
  input.screenImage(JPEG);
  await tick(20);
  assert.equal(controlFrames(socket).filter((f) => f.type === 'session.input_image.append').length, 1);
});

test('a screen image sent while connecting arrives in order before mute once the call starts, and is cleared on cancel or failure', async () => {
  let authorize: (token: string) => void = () => undefined;
  const rig = setup({ authorization: () => new Promise<string>((resolve) => { authorize = resolve; }) });
  rig.input.micOpened(true);
  rig.engine.mic(pcm(4000));
  rig.input.screenImage(JPEG);
  rig.input.micClosed();
  authorize('exec-token');
  await tick(30);
  const socket = rig.board.sockets[0]!;
  const types = socket.sentFrames().map((f) => f.type);
  const imageIndex = types.indexOf('session.input_image.append');
  const muteIndex = types.indexOf('session.input_audio.mute');
  assert.ok(imageIndex > 0, 'the image frame must be sent once the call connects');
  assert.ok(muteIndex > imageIndex, 'the image frame must arrive before mute');
  assert.equal(controlFrames(socket).find((f) => f.type === 'session.input_image.append')?.image, JPEG);

  // Also verify hangUp / dial failure clears a pending image so it never leaks into a subsequent call.
  let authorize2: (token: string) => void = () => undefined;
  let firstAttempt = true;
  const rig2 = setup({
    authorization: () => firstAttempt
      ? new Promise<string>((resolve) => { authorize2 = resolve; })
      : Promise.resolve('exec-token'),
  });
  rig2.input.micOpened(true);
  rig2.input.screenImage(JPEG);
  const ended = rig2.input.endCall();
  firstAttempt = false;
  authorize2('exec-token');
  await ended;
  rig2.input.micOpened(false);
  await tick(30);
  assert.deepEqual(controlFrames(rig2.board.sockets.at(-1)!).filter((f) => f.type === 'session.input_image.append'), []);
});

test('repeated screen images before connect keep the latest bounded frame, and repeated images during an open session all arrive in order', async () => {
  const first = `/9j/${'A'.repeat(16)}`;
  const second = `/9j/${'B'.repeat(16)}`;
  const pre = new PreBuffer();
  pre.setImage(first);
  pre.setImage(second);
  assert.equal(pre.drainImage(), second);
  assert.equal(pre.drainImage(), null);

  // packages/core tsconfig targets es2022, where Promise.withResolvers is unavailable.
  let authorize: (token: string) => void = () => undefined;
  const rig = setup({ authorization: () => new Promise<string>((resolve) => { authorize = resolve; }) });
  rig.input.micOpened(true);
  rig.input.screenImage(first);
  rig.input.screenImage(second);
  authorize('exec-token');
  await tick(30);
  const socket = rig.board.sockets[0]!;
  assert.deepEqual(
    controlFrames(socket).filter((f) => f.type === 'session.input_image.append').map((f) => f.image),
    [second],
  );

  const third = `/9j/${'C'.repeat(16)}`;
  const fourth = `/9j/${'D'.repeat(16)}`;
  rig.input.screenImage(third);
  rig.input.screenImage(fourth);
  await tick(20);
  assert.deepEqual(
    controlFrames(socket).filter((f) => f.type === 'session.input_image.append').map((f) => f.image),
    [second, third, fourth],
  );
});

test('attachHostInput drops oversized newline-terminated and multi-chunk unterminated frames above 128 KiB without buffering or leaking contents, then dispatches subsequent valid frames', async () => {

  const source = new PassThrough();
  const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { configurable: true, value: source });
  const diags: string[] = [];
  const delivered: unknown[] = [];
  const active = {} as never;
  try {
    attachHostInput({
      accessToken: new VoxAccessTokenHolder(() => undefined),
      getRuntime: () => active,
      dispatch: (_r, msg) => { delivered.push(msg); },
      shutdown: async () => undefined,
      clearAuthentication: async () => undefined,
      fatal: (msg) => assert.fail(`unexpected fatal: ${msg}`),
      diag: (msg) => { diags.push(msg); },
    });

    // 1) Single oversized newline-terminated frame (> 128 KiB) containing a marker that must never be logged.
    const secret = 'SECRET_SCREEN_MARKER';
    source.write(`{"t":"screen_image","mime_type":"image/jpeg","data":"${secret}${'A'.repeat(132 * 1024)}"}\n`);
    // 2) Multi-chunk unterminated stream exceeding 128 KiB before newline arrives.
    for (let i = 0; i < 6; i += 1) {
      source.write(Buffer.alloc(32 * 1024, 0x58));
    }
    source.write('\n');
    // 3) Valid frame immediately afterward must still be parsed and dispatched.
    source.write('{"t":"ptt_start"}\n');
    await tick(20);

    assert.deepEqual(delivered, [{ t: 'ptt_start' }]);
    assert.deepEqual(diags, ['dropped oversized frame', 'dropped oversized frame']);
    for (const line of diags) assert.ok(!line.includes(secret));
  } finally {
    source.end();
    Object.defineProperty(process, 'stdin', stdin);
  }
});
