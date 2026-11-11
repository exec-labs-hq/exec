import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Narrator, type NarrationPhase } from '../src/voice/live/Narrator.js';

function setup(options: { speaking?: boolean; canAsk?: boolean } = {}) {
  const log: Array<[string, NarrationPhase]> = [];
  const asked: string[] = [];
  const state = { speaking: options.speaking ?? false, canAsk: options.canAsk ?? true };
  const narrator = new Narrator({
    ask: (text) => { if (state.canAsk) asked.push(text); return state.canAsk; },
    onPhase: (id, phase) => log.push([id, phase]),
    isSpeaking: () => state.speaking,
  });
  return { narrator, log, asked, state };
}

test('a line is asked for at once when the voice is quiet, and reported audible then over', () => {
  const { narrator, log, asked } = setup();
  narrator.say('s1', 'This side is B.');
  assert.deepEqual(asked, ['This side is B.']);
  assert.deepEqual(log, [], 'asking is not speaking');
  narrator.voiceStarted();
  assert.deepEqual(log, [['s1', 'started']]);
  narrator.voiceStopped();
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'ended']]);
});

test('loudness from an earlier reply is not mistaken for the line: it waits for quiet first', () => {
  const { narrator, log, asked, state } = setup({ speaking: true });
  narrator.say('s1', 'Next.');
  assert.deepEqual(asked, [], 'not asked while the voice is still talking');
  narrator.voiceStarted();
  assert.deepEqual(log, [], 'the earlier reply being loud does not start the line');
  state.speaking = false;
  narrator.voiceStopped();
  assert.deepEqual(asked, ['Next.'], 'asked as soon as the voice went quiet');
  narrator.voiceStarted();
  narrator.voiceStopped();
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'ended']]);
});

test('a line that never becomes audible is given up on, so a lesson cannot hang', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'Hello.');
    mock.timers.tick(7_999);
    assert.deepEqual(log, []);
    mock.timers.tick(1);
    assert.deepEqual(log, [['s1', 'skipped']]);
  } finally {
    mock.timers.reset();
  }
});

test('a voice that never goes quiet is cut off after a bound that grows with the line', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'Hello.');
    narrator.voiceStarted();
    mock.timers.tick(6 * 150 + 15_000 - 1);
    assert.deepEqual(log, [['s1', 'started']]);
    mock.timers.tick(1);
    assert.deepEqual(log.at(-1), ['s1', 'ended']);
  } finally {
    mock.timers.reset();
  }
});

test('no call means the line is skipped, never queued for later', () => {
  const { narrator, log, asked } = setup({ canAsk: false });
  narrator.say('s1', 'Hi.');
  assert.deepEqual(log, [['s1', 'skipped']]);
  assert.deepEqual(asked, []);
});

test('speaking over the voice interrupts an audible line and merely cancels one that never played', () => {
  const heard = setup();
  heard.narrator.say('s1', 'Hi.');
  heard.narrator.voiceStarted();
  heard.narrator.interrupted();
  assert.deepEqual(heard.log, [['s1', 'started'], ['s1', 'interrupted']]);

  const unheard = setup();
  unheard.narrator.say('s1', 'Hi.');
  unheard.narrator.interrupted();
  assert.deepEqual(unheard.log, [['s1', 'skipped']]);
});

test('a new line replaces one in flight, and every line is reported exactly once', () => {
  const { narrator, log } = setup();
  narrator.say('s1', 'One.');
  narrator.say('s2', 'Two.');
  narrator.voiceStarted();
  narrator.voiceStopped();
  narrator.voiceStopped();
  narrator.cancel();
  assert.deepEqual(log, [['s1', 'skipped'], ['s2', 'started'], ['s2', 'ended']]);
});

test('hanging up skips a line that was waiting', () => {
  const { narrator, log } = setup();
  narrator.say('s1', 'One.');
  narrator.cancel();
  assert.deepEqual(log, [['s1', 'skipped']]);
});

test('a lesson waiting for quiet expires without cutting off a longer worker reply', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { narrator, log, asked } = setup({ speaking: true });
    narrator.say('s1', 'Next lesson line.');
    mock.timers.tick(10_000);
    assert.deepEqual(asked, [], 'the finite quiet wait must not force speech over the current reply');
    assert.deepEqual(log, [['s1', 'skipped']], 'the lesson still makes bounded progress');
  } finally {
    mock.timers.reset();
  }
});

test('a lesson may start at the quiet deadline if the stop notification was missed', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { narrator, asked, state } = setup({ speaking: true });
    narrator.say('s1', 'Next lesson line.');
    state.speaking = false;
    mock.timers.tick(10_000);
    assert.deepEqual(asked, ['Next lesson line.']);
    narrator.cancel();
  } finally {
    mock.timers.reset();
  }
});
