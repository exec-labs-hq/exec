/** Accepted capture and its turn-ending tail share the service's audio-time budget. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { LiveVoiceInput, type LiveVoiceInputDeps } from '../src/voice/live/LiveVoiceInput.js';
import { InputAudioPacer } from '../src/voice/live/InputAudioPacer.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import { audioFrames, FakeEngine, pcm, switchboard } from './support/liveHarness.js';

const settle = async (): Promise<void> => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const audioBytes = (socket: ReturnType<typeof switchboard>['sockets'][number]): Buffer =>
  Buffer.concat(audioFrames(socket).map(frame => Buffer.from(frame.audio, 'base64')));

function clockedInput(t: TestContext, options: Partial<LiveVoiceInputDeps> = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const engine = new FakeEngine();
  const board = switchboard();
  const events: string[] = [];
  const input = new LiveVoiceInput({
    substrate: engine, socketFactory: url => board.factory(url),
    url: 'wss://api.example/voice', authorization: async () => 'test-token', voice: null,
    onSessionStarted: () => events.push('started'), onSessionEnded: () => events.push('ended'),
    onRequest: () => undefined, onSpeaking: () => undefined,
    onUnavailable: () => events.push('unavailable'), newId: () => 'input-pacing-test',
    tailSilenceMs: 1_500, preBufferMs: 4_000, ...options,
  });
  input.start();
  t.after(async () => { const stopped = input.stop(); t.mock.timers.tick(5); await stopped; });
  const advance = (ms: number): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += 10) t.mock.timers.tick(Math.min(10, ms - elapsed));
  };
  return { input, engine, board, events, advance };
}

test('a closed microphone cannot drain four seconds of startup speech plus its tail as a 5.5-second burst', async t => {
  let authorize!: (token: string) => void;
  const authorization = new Promise<string>(resolve => { authorize = resolve; });
  const { input, engine, board, advance } = clockedInput(t, { authorization: () => authorization });
  const captured = pcm(5_000, 4_000);
  input.micOpened(false);
  engine.mic(captured);
  input.micClosed();
  authorize('test-token');
  await settle();
  advance(5);
  await settle();
  const socket = board.sockets[0]!;
  const burstMs = audioBytes(socket).length / 48;
  assert.ok(burstMs <= 5_000, `sent ${burstMs} ms at once; the service permits at most 5000 ms`);
  advance(1_500);
  assert.deepEqual(audioBytes(socket), Buffer.concat([captured, Buffer.alloc(1_500 * 48)]));
});

function clockedPacer(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const socket = new FakeRealtimeSocket();
  const writes: Array<{ at: number; bytes: number }> = [];
  const send = socket.send.bind(socket);
  socket.send = data => {
    send(data);
    writes.push({ at: Date.now(), bytes: Buffer.from(JSON.parse(data).audio, 'base64').length });
  };
  const failures: string[] = [];
  const pacer = new InputAudioPacer(() => socket, error => failures.push(error.code));
  t.after(() => pacer.cancel());
  const advance = (ms: number): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += 10) t.mock.timers.tick(Math.min(10, ms - elapsed));
  };
  return { pacer, socket, writes, failures, advance };
}

test('accepted catch-up preserves bytes and order within the audio-time rate budget', t => {
  const { pacer, socket, writes, advance } = clockedPacer(t);
  const input = Buffer.alloc(5_500 * 48);
  for (let i = 0; i < input.length; i += 1) input[i] = i % 251;
  const expected = Buffer.from(input);
  assert.equal(pacer.push(input), true);
  assert.equal(audioBytes(socket).length, 4_000 * 48);
  input.fill(0);
  advance(1_500);
  assert.deepEqual(audioBytes(socket), expected, 'queued capture cannot change when its buffer is reused');
  for (let start = 0; start < writes.length; start += 1) {
    let bytes = 0;
    for (let end = start; end < writes.length; end += 1) {
      bytes += writes[end]!.bytes;
      const allowance = (4_000 + 1.1 * (writes[end]!.at - writes[start]!.at)) * 48;
      assert.ok(bytes <= allowance + 1, `audio-time budget exceeded between packets ${start} and ${end}`);
    }
  }
});

test('ordinary realtime capture is sent immediately without adding a timer delay', t => {
  const { pacer, socket, advance } = clockedPacer(t);
  for (let i = 0; i < 100; i += 1) {
    assert.equal(pacer.push(pcm(4_000 + i, 20)), true);
    assert.equal(audioFrames(socket).length, i + 1);
    advance(20);
  }
});

test('an overdue timer cannot accumulate more than four seconds of burst credit', t => {
  const { pacer, socket, writes, advance } = clockedPacer(t);
  assert.equal(pacer.push(pcm(4_000, 6_000)), true);
  t.mock.timers.tick(7_100); // Resume a stalled event loop in one step, not at each timer deadline.
  assert.equal(pacer.push(pcm(5_000, 4_000)), true);
  assert.equal(writes.filter(write => write.at === Date.now()).reduce((sum, write) => sum + write.bytes, 0), 4_000 * 48);
  advance(2_000);
  assert.equal(audioBytes(socket).length, 10_000 * 48);
});

test('a 7.1-second burst fails the real input path before any of it is partially sent', async t => {
  const { input, engine, board, events, advance } = clockedInput(t);
  input.micOpened(false);
  await settle(); advance(5); await settle();
  const socket = board.sockets[0]!;
  engine.mic(pcm(4_000, 7_100));
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
  advance(5); await settle();
  assert.equal(socket.closed, true);
  assert.equal(audioFrames(socket).length, 0);
});

test('packet-count admission bounds a queue of tiny frames independently of its audio length', t => {
  const { pacer, socket, advance } = clockedPacer(t);
  assert.equal(pacer.push(pcm(4_000, 4_000)), true);
  for (let i = 0; i < 256; i += 1) assert.equal(pacer.push(Buffer.from([1, 2])), true);
  assert.equal(pacer.push(Buffer.from([3, 4])), false);
  advance(20);
  assert.equal(audioBytes(socket).length, 4_000 * 48 + 512);
});

test('ending the call cancels accepted pending audio and its pacing timer', async t => {
  const { input, engine, board, advance } = clockedInput(t);
  input.micOpened(false);
  await settle(); advance(5); await settle();
  const socket = board.sockets[0]!;
  engine.mic(pcm(4_000, 6_000));
  assert.equal(audioBytes(socket).length, 4_000 * 48);
  const ended = input.endCall();
  advance(5); await ended;
  advance(5_000);
  assert.equal(audioBytes(socket).length, 4_000 * 48);
});

test('a queued socket failure stops the partial input once and cannot silently resume', async t => {
  const { input, engine, board, events, advance } = clockedInput(t);
  input.micOpened(false);
  await settle(); advance(5); await settle();
  const socket = board.sockets[0]!;
  engine.mic(pcm(4_000, 5_000));
  socket.bufferedAmount = 2 << 20;
  advance(100); await settle();
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
  advance(5); await settle();
  assert.equal(socket.closed, true);
  socket.bufferedAmount = 0;
  advance(2_000);
  assert.equal(audioBytes(socket).length, 4_000 * 48);
  assert.equal(events.filter(event => event === 'unavailable').length, 1);
});

test('mute and the next turn unmute cannot overtake an accepted queued silence tail', async t => {
  const { input, engine, board, advance } = clockedInput(t);
  input.micOpened(false);
  await settle(); advance(5); await settle();
  const socket = board.sockets[0]!;
  engine.mic(pcm(4_000, 4_000));
  input.micClosed();
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(8_000).toString('base64') });
  input.micOpened(false);
  engine.mic(pcm(6_000));
  advance(1_500);
  const frames = socket.sentFrames().slice(1);
  const mute = frames.findIndex(frame => frame.type === 'session.input_audio.mute');
  const unmute = frames.findIndex(frame => frame.type === 'session.input_audio.unmute');
  const beforeMute = frames.slice(0, mute).filter(frame => frame.type === 'session.input_audio.append');
  assert.equal(Buffer.concat(beforeMute.map(frame => Buffer.from(frame.audio, 'base64'))).length, 5_500 * 48);
  assert.ok(mute < unmute);
  assert.equal(frames[unmute + 1]!.type, 'session.input_audio.append');
  assert.deepEqual(Buffer.from(frames[unmute + 1]!.audio, 'base64'), pcm(6_000));
});
