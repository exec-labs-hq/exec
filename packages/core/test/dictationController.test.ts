import assert from 'node:assert/strict';
import test from 'node:test';
import { DictationController } from '../src/voice-input/dictationController.js';
import type { TakeHandlers } from '../src/voice-input/dictationClient.js';
import type { VoiceInputToHost } from '../src/voice-input/protocol.js';

const frame = (): Buffer => Buffer.alloc(960, 1);

function setup(options: { micOk?: boolean; capMs?: number } = {}) {
  const calls: string[] = [];
  const sent: VoiceInputToHost[] = [];
  const mic: boolean[] = [];
  let onFrame: (pcm: Buffer) => void = () => undefined;
  let handlers: TakeHandlers | null = null;
  const controller = new DictationController({
    client: {
      startTake: (id, language, next) => { calls.push(`start:${id}:${language ?? '-'}`); handlers = next; },
      audio: (pcm) => calls.push(`audio:${pcm.length}`),
      endTake: () => calls.push('end'),
      cancelTake: () => calls.push('cancel'),
      close: () => calls.push('close'),
    },
    frames: (callback) => { onFrame = callback; return () => calls.push('unsubscribe'); },
    mic: (open) => { mic.push(open); return open ? options.micOk ?? true : true; },
    send: (message) => sent.push(message),
    log: () => undefined,
    ...(options.capMs === undefined ? {} : { capMs: options.capMs }),
  });
  const speak = (frames: number) => { for (let i = 0; i < frames; i += 1) onFrame(frame()); };
  return { controller, calls, sent, mic, speak, emit: (pcm: Buffer) => onFrame(pcm), handlers: () => handlers! };
}

test('speech leaves in 100ms chunks while the key is held, and the last partial chunk leaves on release', () => {
  const { controller, calls, mic, speak } = setup();
  controller.start('t1', 'hi');
  speak(12); // 12 frames of 20ms: two full chunks of five, two frames left
  assert.deepEqual(calls, ['start:t1:hi', 'audio:4800', 'audio:4800']);
  controller.stop('t1');
  assert.deepEqual(calls.slice(3), ['audio:1920', 'end']);
  assert.deepEqual(mic, [true, false], 'the microphone is open only for the take');
});

test('frames outside a take are ignored', () => {
  const { controller, calls, speak } = setup();
  speak(10);
  controller.start('t1', undefined);
  controller.stop('t1');
  speak(10);
  assert.deepEqual(calls, ['start:t1:-', 'end']);
});

test('the final text is reported once, naming the take', () => {
  const { controller, sent, handlers } = setup();
  controller.start('t1', undefined);
  controller.stop('t1');
  handlers().onFinal('hello');
  handlers().onFinal('again');
  assert.deepEqual(sent, [{ t: 'dictation_result', take_id: 't1', text: 'hello' }]);
});

test('a microphone that cannot open fails the take at once and starts nothing', () => {
  const { controller, calls, sent } = setup({ micOk: false });
  controller.start('t1', undefined);
  assert.deepEqual(sent, [{ t: 'dictation_failed', take_id: 't1', reason: 'mic' }]);
  assert.deepEqual(calls, []);
});

test('cancel drops the take, closes the microphone and reports nothing', () => {
  const { controller, calls, sent, mic, speak, handlers } = setup();
  controller.start('t1', undefined);
  speak(5);
  controller.cancel();
  handlers().onFinal('late');
  assert.deepEqual(sent, []);
  assert.equal(calls.at(-1), 'cancel');
  assert.deepEqual(mic, [true, false]);
});

test('starting a take while one is open cancels the first', () => {
  const { controller, calls, sent, handlers } = setup();
  controller.start('t1', undefined);
  const first = handlers();
  controller.start('t2', undefined);
  first.onFinal('stale');
  assert.deepEqual(sent, []);
  assert.deepEqual(calls, ['start:t1:-', 'cancel', 'start:t2:-']);
});

test('stop for another take, or a second stop, does nothing', () => {
  const { controller, calls } = setup();
  controller.start('t1', undefined);
  controller.stop('other');
  controller.stop('t1');
  controller.stop('t1');
  assert.deepEqual(calls, ['start:t1:-', 'end']);
});

test('a failure closes the microphone, is reported, and its audio can be sent again', () => {
  const { controller, calls, sent, mic, speak, handlers } = setup();
  controller.start('t1', 'hi');
  speak(5);
  handlers().onFailed('timeout');
  assert.deepEqual(sent, [{ t: 'dictation_failed', take_id: 't1', reason: 'timeout' }]);
  assert.deepEqual(mic, [true, false]);
  calls.length = 0;
  controller.retry('t1');
  assert.deepEqual(calls, ['start:t1:hi', 'audio:4800', 'end']);
  handlers().onFinal('worked');
  assert.deepEqual(sent.at(-1), { t: 'dictation_result', take_id: 't1', text: 'worked' });
});

test('retry with nothing kept answers with a failure instead of hanging', () => {
  const { controller, sent } = setup();
  controller.retry('t9');
  assert.deepEqual(sent, [{ t: 'dictation_failed', take_id: 't9', reason: 'upstream' }]);
});

test('a new take discards the audio kept for retry', () => {
  const { controller, sent, speak, handlers } = setup();
  controller.start('t1', undefined);
  speak(5);
  handlers().onFailed('upstream');
  controller.start('t2', undefined);
  controller.cancel();
  controller.retry('t1');
  assert.deepEqual(sent.at(-1), { t: 'dictation_failed', take_id: 't1', reason: 'upstream' });
});

test('the host stops a take that outlives its time cap, even if the desktop never does', async () => {
  const { controller, calls, mic } = setup({ capMs: 20 });
  controller.start('t1', undefined);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(calls, ['start:t1:-', 'end']);
  assert.deepEqual(mic, [true, false]);
  controller.stop('t1');
  assert.equal(calls.length, 2);
});

test('no more audio than the cap allows is kept or sent', () => {
  const { controller, calls, emit } = setup();
  controller.start('t1', undefined);
  const big = Buffer.alloc(48_000 * 100, 1);
  emit(big);
  emit(big);
  const sentBytes = calls.filter((call) => call.startsWith('audio:')).reduce((sum, call) => sum + Number(call.slice(6)), 0);
  assert.ok(sentBytes <= 48_000 * 125, `sent ${sentBytes} bytes`);
});

test('dispose cancels, unsubscribes and closes the socket', () => {
  const { controller, calls } = setup();
  controller.start('t1', undefined);
  controller.dispose();
  assert.deepEqual(calls.slice(-3), ['cancel', 'unsubscribe', 'close']);
});

for (const frames of [2, 7]) {
  test(`Retry preserves all ${frames} frames including the unsent PCM tail`, () => {
    const { controller, calls, speak, handlers } = setup();
    controller.start('retry-tail', undefined);
    speak(frames);
    const beforeFailure = [...calls];
    handlers().onFailed('upstream');
    assert.deepEqual(calls, beforeFailure, 'failure must retain the tail without posting to the failed socket');
    calls.length = 0;
    controller.retry('retry-tail');
    const replayed = calls.filter((call) => call.startsWith('audio:'));
    assert.deepEqual(replayed, frames < 5 ? ['audio:1920'] : ['audio:4800', 'audio:1920']);
    assert.equal(calls.at(-1), 'end');
    controller.dispose();
  });
}
