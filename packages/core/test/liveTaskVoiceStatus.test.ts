/** A progress note is said only when nothing else is going on, and never held for later. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_GAP_MS, TaskVoice } from '../src/voice/live/TaskVoice.js';
import type { AppendKind } from '../src/voice/live/protocol.js';

function rig() {
  const sent: Array<{ kind: AppendKind; content: string }> = [];
  const spoken: string[] = [];
  const state = { open: true, speaking: false, pending: false, responding: false, talking: false, now: 1_000_000, reserved: 0 };
  const floor = {
    get open() { return state.open; },
    get speaking() { return state.speaking; },
    get pending() { return state.pending; },
    get responding() { return state.responding; },
    expectVoice: () => { state.reserved += 1; return state.reserved; },
    abandonExpected: () => undefined,
  };
  const voice = new TaskVoice(
    {
      append: (kind, _id, content) => { sent.push({ kind, content }); },
      speak: (_id, content) => { spoken.push(content); return Promise.resolve({ status: 'sent' as const }); },
    },
    floor, () => state.talking, undefined, () => state.now,
  );
  return { voice, sent, spoken, state };
}

test('a status is sent when the voice is quiet, and reserves nothing a result would wait for', () => {
  const { voice, sent, state } = rig();
  voice.append('status', 'd1', 'Reading the CI logs.');
  assert.deepEqual(sent, [{ kind: 'status', content: 'Reading the CI logs.' }]);
  assert.equal(state.reserved, 0);
});

for (const [name, busy] of [
  ['the person is talking', (s: ReturnType<typeof rig>['state']) => { s.talking = true; }],
  ['the voice is speaking', (s: ReturnType<typeof rig>['state']) => { s.speaking = true; }],
  ['a reply is on its way', (s: ReturnType<typeof rig>['state']) => { s.responding = true; }],
  ['the floor is taken', (s: ReturnType<typeof rig>['state']) => { s.open = false; }],
] as const) {
  test(`a status is dropped, not held, while ${name}`, () => {
    const { voice, sent, state } = rig();
    busy(state);
    voice.append('status', 'd1', 'Stale by the time anyone could hear it.');
    state.talking = state.speaking = state.responding = false;
    state.open = true;
    voice.release();
    assert.deepEqual(sent, []);
  });
}

test('notes are spaced across every task', () => {
  const { voice, sent, state } = rig();
  voice.append('status', 'a', 'One.');
  voice.append('status', 'b', 'Two, from another task.');
  state.now += STATUS_GAP_MS - 1;
  voice.append('status', 'a', 'Three.');
  state.now += 1;
  voice.append('status', 'a', 'Four.');
  assert.deepEqual(sent.map((item) => item.content), ['One.', 'Four.']);
});

test('a result that is waiting is not delayed by a note', () => {
  const { voice, sent, spoken, state } = rig();
  state.talking = true;
  voice.append('commentary', 'd1', 'The test passed.');
  state.talking = false;
  voice.append('status', 'd1', 'Still reading.');
  assert.deepEqual(sent, []);
  voice.release();
  assert.deepEqual(spoken, ['The test passed.']);
});

test('a result is still spoken the moment the voice is quiet, whatever notes came before', () => {
  const { voice, sent, spoken } = rig();
  voice.append('status', 'd1', 'Reading.');
  voice.append('commentary', 'd1', 'Done.');
  assert.equal(sent.length, 1);
  assert.deepEqual(spoken, ['Done.']);
});

test('blank or whitespace-only status neither sends nor consumes the 10s budget, and surrounding whitespace is trimmed', () => {
  const { voice, sent } = rig();
  voice.append('status', 'd1', '');
  voice.append('status', 'd1', '   \n\t  ');
  assert.deepEqual(sent, []);
  voice.append('status', 'd1', '  Reading the CI logs.  ');
  assert.deepEqual(sent, [{ kind: 'status', content: 'Reading the CI logs.' }]);
});
