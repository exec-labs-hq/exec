import { expect, test } from 'vitest';

import { MAX_OPEN_MESSAGES, TurnOutput } from '../turn-output.js';

test('the reply is the newest completed message', () => {
  const output = new TurnOutput();
  output.completed('a', 'First thought.');
  output.completed('b', 'All done.');
  expect(output.text()).toBe('All done.');
});

test('streamed words stand in until a message completes, and completion replaces them', () => {
  const output = new TurnOutput();
  output.delta('m', 'Now ');
  output.delta('m', 'working');
  expect(output.text()).toBe('Now working');
  output.completed('m', 'Now working on it.');
  expect(output.text()).toBe('Now working on it.');
});

test('a completed message is preferred over words still streaming for a later one', () => {
  const output = new TurnOutput();
  output.completed('a', 'Settled reply.');
  output.delta('b', 'half a sent');
  expect(output.text()).toBe('Settled reply.');
});

test('nothing said yet reads as empty', () => {
  expect(new TurnOutput().text()).toBe('');
});

// Fail-before-fix: every message of a turn was kept in two maps until the turn ended. A task that runs for
// hours says thousands of things, and only the newest is ever read.
test('a long turn holds only the newest reply, not every message it has said', () => {
  const output = new TurnOutput();
  for (let i = 0; i < 5_000; i += 1) {
    output.delta(`m${i}`, 'x'.repeat(100));
    output.completed(`m${i}`, `reply ${i}`);
  }
  expect(output.text()).toBe('reply 4999');
  expect(output.openMessages()).toBe(0);
});

// A message that streams but never completes (a dropped event) must not grow without bound either.
test('messages that never complete are capped, dropping the oldest', () => {
  const output = new TurnOutput();
  for (let i = 0; i < MAX_OPEN_MESSAGES * 4; i += 1) output.delta(`m${i}`, `words ${i}`);
  expect(output.openMessages()).toBe(MAX_OPEN_MESSAGES);
  expect(output.text()).toBe(`words ${MAX_OPEN_MESSAGES * 4 - 1}`);
});
