import { expect, test } from 'vitest';
import { KEEP_HOLDING, NOT_LISTENING, talkKeyLines } from '../talk-key-lines.js';

const none = { handsFree: false, unheard: false };

test('a held key with nothing said yet arms the lock, and nothing else changes', () => {
  expect(talkKeyLines('ptt_arming', false, none, '⌥ ⌘')).toEqual({ status: null, detail: null, arming: true, unheard: false, locked: false });
  expect(talkKeyLines('ptt_capture', false, none, '⌥ ⌘').arming).toBe(false);
  expect(KEEP_HOLDING).toBe('Keep holding to lock');
});

test('hands-free shows the lock whatever the voice is doing', () => {
  for (const state of ['handsfree_locked', 'speaking', 'thinking'] as const) {
    expect(talkKeyLines(state, false, { handsFree: true, unheard: false }, '⌥ ⌘').locked).toBe(true);
  }
});

test('talk that was not heard says so, and names the keys that would have heard it', () => {
  expect(talkKeyLines('on_call', false, { handsFree: false, unheard: true }, '⌥ ⌘')).toEqual({
    status: NOT_LISTENING, detail: 'Hold ⌥ ⌘ to talk', arming: false, unheard: true, locked: false,
  });
});

test('a muted call hears nothing either way, so it shows none of it', () => {
  expect(talkKeyLines('ptt_arming', true, { handsFree: true, unheard: true }, '⌥ ⌘')).toEqual({
    status: null, detail: null, arming: false, unheard: false, locked: false,
  });
});
