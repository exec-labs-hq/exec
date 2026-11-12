/**
 * Lesson lines asked for ahead (feature: exec-live lessons): the next line is requested while the
 * current one is heard, so the voice runs on, and the voice's own words tell where it moved on.
 * Before this, each line was asked for only after the last went quiet: ~3 s of silence between them.
 */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { LineAligner, words } from '../src/voice/live/LineAligner.js';
import { Narrator, type NarrationPhase } from '../src/voice/live/Narrator.js';
import { Playback } from '../src/voice/live/Playback.js';

function setup() {
  const log: Array<[string, NarrationPhase]> = [];
  const asked: string[] = [];
  const narrator = new Narrator({
    ask: (text) => { asked.push(text); return true; },
    onPhase: (id, phase) => log.push([id, phase]),
    isSpeaking: () => false,
  });
  return { narrator, log, asked };
}

const timed = (run: () => void): void => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  try { run(); } finally { mock.timers.reset(); }
};

test('words match however the voice writes small numbers and punctuation', () => {
  assert.deepEqual(words('System 1, is "fast".'), ['system', 'one', 'is', 'fast']);
  assert.deepEqual(words('System one is fast'), ['system', 'one', 'is', 'fast']);
});

test('a common preamble word needs consecutive evidence before the line has begun', () => {
  const aligner = new LineAligner();
  aligner.follow('A loop repeats work.', null);
  aligner.hear(' Let me give you a quick introduction.');
  assert.equal(aligner.begun, false);
  aligner.hear(' A loop');
  assert.equal(aligner.begun, true, 'the actual words still establish the line');
});

test('short lines and consecutive common words split across deltas still begin', () => {
  for (const line of ['One.', 'A.', 'It is.', 'A loop.']) {
    const aligner = new LineAligner();
    aligner.follow(line, null);
    aligner.hear(line);
    assert.equal(aligner.begun, true, line);
  }
  const aligner = new LineAligner();
  aligner.follow('It is on the board.', null);
  aligner.hear(' It');
  assert.equal(aligner.begun, false, 'one common word is insufficient');
  aligner.hear(' is');
  assert.equal(aligner.begun, true, 'two consecutive matching words can span deltas');
});

test('the aligner moves on only when the words are the queued line\'s, even when both start alike', () => {
  const aligner = new LineAligner();
  aligner.follow('System 1 is fast, automatic, and intuitive.', 'System 2 is slow and deliberate.');
  assert.equal(aligner.hear(' System one is'), false, 'the current line\'s own start is not the next line');
  assert.equal(aligner.hear(' fast, automatic,'), false);
  assert.equal(aligner.hear(' and intuitive.'), false);
  assert.equal(aligner.hear(' System two'), true);
  assert.equal(aligner.hear(' is slow'), false, 'moving on is reported once');
});

test('a reworded phrase is caught up with, so the boundary is still found', () => {
  const aligner = new LineAligner();
  aligner.follow('A hash map stores pairs so you can look a value up fast.', 'Inside, it keeps an array of buckets.');
  aligner.hear(' A hash map keeps key value pairs, letting you find any value very quickly.');
  assert.equal(aligner.hear(' Inside, it keeps'), true);

  const loose = new LineAligner();
  loose.follow('First we count every item in the list one by one.', 'Then we add them up.');
  assert.equal(loose.hear(' We begin by tallying each element of that array individually.'), false);
  assert.equal(loose.hear(' Then we add'), true, 'a long reworded stretch still reaches the next line');
});

test('the next line is asked for while the current one is heard, and starts when its words are heard', () => timed(() => {
  const { narrator, log, asked } = setup();
  narrator.say('s1', 'Loops repeat work.');
  narrator.heard(' Loops repeat work.', 0);
  narrator.voiceStarted();
  narrator.say('s2', 'Each pass is one iteration.');
  assert.deepEqual(asked, ['Loops repeat work.', 'Each pass is one iteration.'], 'asked at once, not after quiet');
  assert.deepEqual(log, [['s1', 'started']]);
  // Its words are stamped 1.2 s into this stretch of speech, so that is when they are heard.
  narrator.heard(' Each pass', 1_200);
  mock.timers.tick(1_199);
  assert.deepEqual(log, [['s1', 'started']], 'not when the text arrives: it runs ahead of the sound');
  mock.timers.tick(1);
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'ended'], ['s2', 'started']]);
  narrator.voiceStopped();
  assert.deepEqual(log.at(-1), ['s2', 'ended']);
}));

test('words that arrive before the line is audible still count (its text runs about a second ahead)', () => timed(() => {
  const { narrator, log } = setup();
  narrator.say('s1', 'A loop repeats the same work many times over.');
  narrator.heard(' A loop repeats the same', 0);
  narrator.voiceStarted();
  narrator.say('s2', 'The same work again is one pass.');
  narrator.heard(' work many times over.', 900);
  mock.timers.tick(5_000);
  assert.deepEqual(log, [['s1', 'started']], 'the rest of this line is not taken for the next');
  narrator.heard(' The same work', 2_000);
  mock.timers.tick(0);
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'ended'], ['s2', 'started']]);
}));

test('a pause before the next line is heard is not the end of the line; unrecognised words still hand over', () => timed(() => {
  const { narrator, log } = setup();
  narrator.say('s1', 'One.');
  narrator.heard(' One.', 0);
  narrator.voiceStarted();
  narrator.say('s2', 'Two.');
  narrator.voiceStopped();
  assert.deepEqual(log, [['s1', 'started']], 'the voice paused: the line is still being said');
  narrator.heard(' Something else.', 5_000);
  narrator.voiceStarted();
  mock.timers.tick(2_499);
  assert.deepEqual(log, [['s1', 'started']]);
  mock.timers.tick(1);
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'ended'], ['s2', 'started']]);
}));

test('a stall mid-line keeps the line, and the next starts when its own words are heard after it', () => timed(() => {
  // Measured: the service paused 1.7 s inside a line. Ending the line there drew the next step
  // over the rest of this one, 1.4 s too early.
  const { narrator, log } = setup();
  narrator.say('s1', 'To insert, it hashes the key and stores the pair.');
  narrator.heard(' To insert,', 0);
  narrator.voiceStarted();
  narrator.say('s2', 'To look one up, it hashes again.');
  // The rest of the line arrives as text before the stall; its sound comes after.
  narrator.heard(' it hashes the key and stores the pair.', 1_000);
  narrator.heard(' To look one up,', 3_200);
  mock.timers.tick(800);
  narrator.voiceStarted(); // "To insert," is still being heard
  mock.timers.tick(1_500);
  narrator.voiceStopped();
  mock.timers.tick(200);
  narrator.voiceStarted(); // the sound is back, 1.7 s after it stopped
  assert.deepEqual(log, [['s1', 'started']], 'the stall did not end the line');
  // Pinned to the first word not yet heard (stamp 1000) when the sound came back: 2.2 s to the next line.
  mock.timers.tick(2_199);
  assert.deepEqual(log, [['s1', 'started']]);
  mock.timers.tick(1);
  assert.deepEqual(log, [['s1', 'started'], ['s1', 'ended'], ['s2', 'started']]);
}));

test('an interruption or a stop also ends the queued line, exactly once', () => {
  for (const end of ['interrupted', 'cancel'] as const) {
    const { narrator, log } = setup();
    narrator.say('s1', 'One.');
    narrator.heard(' One.', 0);
    narrator.voiceStarted();
    narrator.say('s2', 'Two.');
    if (end === 'interrupted') narrator.interrupted();
    else narrator.cancel();
    narrator.voiceStopped();
    narrator.cancel();
    assert.deepEqual(log, [['s1', 'started'], ['s2', 'skipped'], ['s1', end === 'interrupted' ? 'interrupted' : 'skipped']]);
  }
});

test('a hushed voice drops what it is still saying until it goes quiet, then is heard again', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const played: Buffer[] = [];
    let opened = 0;
    const playback = new Playback({
      substrate: { play: (pcm) => played.push(pcm), flush: () => undefined },
      onSpeaking: () => undefined,
      lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
      touch: () => undefined,
      onOpen: () => { opened += 1; },
      lineEndQuietMs: 1_500,
    });
    const loud = Buffer.alloc(4_800);
    for (let i = 0; i < loud.length; i += 2) loud.writeInt16LE(3_000, i);
    playback.hush();
    playback.voice(loud);
    mock.timers.tick(1_000);
    playback.voice(loud);
    mock.timers.tick(1_499);
    assert.equal(played.length, 0, 'the rest of the sentence is not played');
    assert.equal(playback.open, false);
    mock.timers.tick(1);
    assert.equal(playback.open, true);
    assert.equal(opened, 1);
    playback.voice(loud);
    assert.equal(played.length, 1, 'the next reply is heard');
  } finally {
    mock.timers.reset();
  }
});

test('the person taking their turn ends a hush, so their answer is never dropped', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const played: Buffer[] = [];
    const playback = new Playback({
      substrate: { play: (pcm) => played.push(pcm), flush: () => undefined },
      onSpeaking: () => undefined,
      lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
      touch: () => undefined,
      onOpen: () => undefined,
    });
    playback.hush();
    playback.takeFloor();
    playback.releaseFloor();
    playback.voice(Buffer.alloc(4_800, 1));
    assert.equal(played.length, 1);
  } finally {
    mock.timers.reset();
  }
});

test('two lines run together in the voice\'s own words are still told apart', () => {
  // Heard on the real service: the end of one line and the start of the next were merged.
  const aligner = new LineAligner();
  aligner.follow(
    'First, a hash map stores key-value pairs, where each key is turned into an index by a hash function so we know roughly where to put it.',
    'The hash function takes a key and computes a number, which we reduce into a valid index of an internal array that holds our buckets.',
  );
  assert.equal(aligner.hear(' key-value pairs, where each key is turned into an index by a hash function,'), false);
  assert.equal(aligner.hear(' and that hash function computes a number'), true);
});
