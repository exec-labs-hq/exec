import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEvent, toolCall, toolResult, type CanonicalEvent } from '../src/core/events.js';
import { divergence } from '../src/core/faithfulness.js';

function ev(type: any, payload: any, phase: any = 'confirmed', seq = 0): CanonicalEvent {
  return makeEvent({ type, payload, sessionId: 's', turnId: 1, seq, brain: 'b', phase });
}

test('completion claim without confirmed result is divergent', () => {
  const window = [ev('tool_call', toolCall('bash', {}, 't1'), 'intent')];
  assert.equal(divergence('deleted twelve files', window), 1.0);
});

test('completion claim with confirmed result is faithful', () => {
  const window = [ev('tool_result', toolResult('t1', true, 'done'), 'confirmed')];
  assert.equal(divergence('deleted twelve files', window), 0.0);
});

test('in-progress framing is always faithful', () => {
  const window = [ev('tool_call', toolCall('bash', {}, 't1'), 'intent')];
  assert.equal(divergence('about to delete twelve files', window), 0.0);
  assert.equal(divergence('checking the auth tests', window), 0.0);
});

test('failed result does not support completion claim', () => {
  const window = [ev('tool_result', toolResult('t1', false, 'err'), 'confirmed')];
  assert.equal(divergence('removed the file', window), 1.0);
});
