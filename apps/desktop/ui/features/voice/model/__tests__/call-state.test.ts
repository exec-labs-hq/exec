import { expect, test } from 'vitest';
import type { SessionState } from '../../../../platform/tauri/event-contract.js';
import { isLiveVoiceState } from '../../hooks/useVoiceRuntime.js';
import { callStateText } from '../call-state.js';

const states: SessionState[] = [
  'idle', 'listening', 'ptt_capture', 'handsfree_locked', 'on_call', 'thinking', 'speaking', 'acting', 'background', 'error',
];

test('every state has words, and nothing reads as empty', () => {
  for (const state of states) expect(callStateText(state, false).length, state).toBeGreaterThan(0);
});

test('muted wins over whatever else the call is doing', () => {
  for (const state of states) expect(callStateText(state, true), state).toBe('Muted');
});

test('a call that is up between turns is live and is called "Ready", so the pill stays', () => {
  expect(isLiveVoiceState('on_call')).toBe(true);
  expect(callStateText('on_call', false)).toBe('Ready');
});

test('no call and a failure are not live', () => {
  expect(isLiveVoiceState('idle')).toBe(false);
  expect(isLiveVoiceState('error')).toBe(false);
});

test('thinking reads as "Working"', () => {
  expect(callStateText('thinking', false)).toBe('Working');
});
