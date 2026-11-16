import { describe, expect, test } from 'vitest';
import { describeStep, FIRST_NOTE_MS, lastSentence, MAX_NOTES, NOTE_GAP_MS, TurnDigest } from '../turn-digest.js';

describe('lastSentence', () => {
  test('is the newest sentence that is finished', () => {
    expect(lastSentence("I'll check the logs. Now I am read", false)).toBe("I'll check the logs.");
    expect(lastSentence("I'll check the logs. Then the tests.", false)).toBe("I'll check the logs.");
  });

  // Wrong outcome: the sentence a message ends on is never found, so "I'll check the tests." before a tool is lost.
  test('a message that ends on its sentence counts when the message is final', () => {
    expect(lastSentence("I'll check the failing auth tests.", true)).toBe("I'll check the failing auth tests.");
    expect(lastSentence("I'll check the failing auth tests.", false)).toBeNull();
    expect(lastSentence("I'll check the logs. Now the failing auth tests.", true)).toBe('Now the failing auth tests.');
  });

  test('ignores fragments, and bounds what it keeps', () => {
    expect(lastSentence('Ok. ', true)).toBeNull();
    expect(lastSentence(`${'word '.repeat(200)}ends here. `, false)!.length).toBeLessThanOrEqual(203);
    expect(lastSentence('', true)).toBeNull();
  });

  // Wrong outcome: a link or a key in the agent's sentence is read aloud.
  test('never keeps a link or a long token', () => {
    const said = lastSentence('See https://example.com/a?token=abc for sk_live_4eC39HqLyjWDarjtT1zdp7dc details. ', false)!;
    expect(said).not.toMatch(/https|sk_live/);
    expect(said).toContain('a link');
  });
});

describe('describeStep', () => {
  test('names a file by its name only', () => {
    expect(describeStep('Read', 'packages/core/src/voice/live/TaskVoice.ts')).toBe('Read TaskVoice.ts');
  });

  // Wrong outcome: a command line, with whatever secret is in it, becomes part of what is said.
  test('leaves out a command line, a link and a token', () => {
    expect(describeStep('Ran', 'curl -H "Authorization: Bearer abc" https://x.io')).toBe('Ran');
    expect(describeStep('Searched', 'https://x.io/a.html')).toBe('Searched');
    expect(describeStep('Ran https://x.io/a?k=1 sk_live_4eC39HqLyjWDarjtT1zdp7dc')).not.toMatch(/https|sk_live/);
  });

  test('clips a long label', () => {
    expect(describeStep('x '.repeat(100)).length).toBeLessThanOrEqual(83);
  });
});

describe('TurnDigest', () => {
  const start = 1_000_000;

  test('says what the agent said it would do, and the step it is on, once a tool follows', () => {
    const digest = new TurnDigest(start);
    digest.text("I'll check the failing auth tests.");
    digest.activity('Read', 'src/auth.test.ts');
    expect(digest.note(start + FIRST_NOTE_MS)).toBe(
      'The agent said: "I\'ll check the failing auth tests.". Latest step: Read auth.test.ts.',
    );
  });

  // Wrong outcome: the answer being written at the end is narrated sentence by sentence before it is done.
  test('never narrates text that no tool followed', () => {
    const digest = new TurnDigest(start);
    digest.text('The auth test times out because the mock token expires after five minutes. Fix: raise the TTL.');
    expect(digest.note(start + 60_000)).toBeNull();
  });

  // Wrong outcome: the voice says the same thing again, or rambles through every tool call.
  test('says nothing until something changed, and not more often than the gap', () => {
    const digest = new TurnDigest(start);
    digest.activity('Read', 'a.ts');
    expect(digest.note(start + FIRST_NOTE_MS - 1)).toBeNull();
    expect(digest.note(start + FIRST_NOTE_MS)).toBe('Latest step: Read a.ts.');
    expect(digest.note(start + 10 * NOTE_GAP_MS)).toBeNull();
    digest.activity('Read', 'a.ts');
    expect(digest.note(start + 10 * NOTE_GAP_MS)).toBeNull();
    digest.activity('Edited', 'b.ts');
    expect(digest.note(start + FIRST_NOTE_MS + NOTE_GAP_MS - 1)).toBeNull();
    expect(digest.note(start + FIRST_NOTE_MS + NOTE_GAP_MS)).toBe('Latest step: Edited b.ts.');
  });

  test('a sentence already said is not said again when the same message keeps growing', () => {
    const digest = new TurnDigest(start);
    digest.text("I'll check the logs.");
    digest.activity('Read');
    expect(digest.note(start + FIRST_NOTE_MS)).toContain("I'll check the logs.");
    digest.text("I'll check the logs. Then I will run the tests.");
    digest.activity('Read');
    digest.text("I'll check the logs. Then I will run the tests.");
    digest.activity('Ran tests');
    expect(digest.note(start + FIRST_NOTE_MS + NOTE_GAP_MS)).toBe('The agent said: "Then I will run the tests.". Latest step: Ran tests.');
  });

  test('does not repeat the same opening sentence on later tool steps until a new sentence is written', () => {
    const digest = new TurnDigest(start);
    digest.text("I'll check the auth tests.");
    digest.activity('Read', 'src/auth.test.ts');
    expect(digest.note(start + FIRST_NOTE_MS)).toBe(
      'The agent said: "I\'ll check the auth tests.". Latest step: Read auth.test.ts.',
    );

    digest.activity('Edited', 'src/auth.ts');
    expect(digest.note(start + FIRST_NOTE_MS + NOTE_GAP_MS)).toBe('Latest step: Edited auth.ts.');

    digest.text('Now I will run the test suite.');
    digest.activity('Ran', 'npm test');
    expect(digest.note(start + FIRST_NOTE_MS + 2 * NOTE_GAP_MS)).toBe(
      'The agent said: "Now I will run the test suite.". Latest step: Ran.',
    );
  });

  // Wrong outcome: a long turn is narrated without end.
  test('stops after a bounded number of notes', () => {
    const digest = new TurnDigest(start);
    let said = 0;
    for (let i = 0; i < MAX_NOTES * 2; i += 1) {
      digest.activity(`Step ${i}`);
      if (digest.note(start + FIRST_NOTE_MS + i * NOTE_GAP_MS) !== null) said += 1;
    }
    expect(said).toBe(MAX_NOTES);
  });
});
