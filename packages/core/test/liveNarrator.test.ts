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

/** The voice says `text`: its words arrive first, then its sound, as on the real service. */
const voice = (narrator: Narrator, text: string): void => {
  narrator.heard(` ${text}`, 0);
  narrator.voiceStarted();
};

test('a line is asked for at once when the voice is quiet, and reported audible then over', () => {
  const { narrator, log, asked } = setup();
  narrator.say('s1', 'This side is B.');
  assert.deepEqual(asked, ['This side is B.']);
  assert.deepEqual(log, [], 'asking is not speaking');
  voice(narrator, 'This side is B.');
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
  voice(narrator, 'Next.');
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
    voice(narrator, 'Hello.');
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
  voice(heard.narrator, 'Hi.');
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
  voice(narrator, 'Two.');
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

test('a preamble before the line is not the line: it starts when its own words are heard', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 50_000 });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'A loop repeats work.');
    // Measured on the service: "Sure, let me show you." then the line, in one stretch of speech.
    narrator.heard(' Sure, let me show you.', 1_000);
    narrator.voiceStarted();
    narrator.heard(' A loop repeats work.', 2_400);
    assert.deepEqual(log, [], 'the preamble is not the line');
    mock.timers.tick(1_399);
    assert.deepEqual(log, []);
    mock.timers.tick(1);
    assert.deepEqual(log, [['s1', 'started']], 'heard 1.4 s after the stretch began, as its stamps say');
  } finally {
    mock.timers.reset();
  }
});

test('a line whose words are never recognised still starts shortly after its sound', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'A loop repeats work.');
    narrator.heard(' Something else entirely.', 0);
    narrator.voiceStarted();
    mock.timers.tick(2_499);
    assert.deepEqual(log, []);
    mock.timers.tick(1);
    assert.deepEqual(log, [['s1', 'started']]);
  } finally {
    mock.timers.reset();
  }
});

test('quiet before the fallback defers the start until sound returns', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'A loop repeats work.');
    narrator.heard(' Certainly!', 0);
    narrator.voiceStarted();
    mock.timers.tick(100);
    narrator.voiceStarted();
    mock.timers.tick(1_500);
    narrator.voiceStopped();
    mock.timers.tick(900);
    assert.deepEqual(log, [], 'the original fallback must not start a line in silence');
    narrator.voiceStarted();
    mock.timers.tick(2_499);
    assert.deepEqual(log, [], 'resumed sound owns a fresh fallback');
    mock.timers.tick(1);
    assert.deepEqual(log, [['s1', 'started']]);
    narrator.voiceStopped();
    assert.deepEqual(log.at(-1), ['s1', 'ended']);
  } finally {
    mock.timers.reset();
  }
});

test('quiet before the fallback still has a bounded wait when sound never returns', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'A loop repeats work.');
    narrator.voiceStarted();
    mock.timers.tick(1_500);
    narrator.voiceStopped();
    mock.timers.tick(8_000);
    assert.deepEqual(log, [['s1', 'skipped']], 'silence settles the line without reporting a start');
  } finally {
    mock.timers.reset();
  }
});

test('cancelling a deferred fallback settles it once without late start or end events', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'A loop repeats work.');
    narrator.voiceStarted();
    mock.timers.tick(1_500);
    narrator.voiceStopped();
    narrator.cancel();
    narrator.voiceStarted();
    mock.timers.tick(30_000);
    assert.deepEqual(log, [['s1', 'skipped']]);
  } finally {
    mock.timers.reset();
  }
});

test('a common word in a preamble cannot start the requested step', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  try {
    const { narrator, log } = setup();
    narrator.say('s1', 'A loop repeats work.');
    narrator.heard(' Let me give you a quick introduction.', 0);
    narrator.voiceStarted();
    assert.deepEqual(log, [], 'the preamble is not the requested line');
    narrator.heard(' A loop repeats work.', 1_000);
    mock.timers.tick(999);
    assert.deepEqual(log, [], 'the real line is not audible yet');
    mock.timers.tick(1);
    assert.deepEqual(log, [['s1', 'started']]);
    narrator.voiceStopped();
  } finally {
    mock.timers.reset();
  }
});
