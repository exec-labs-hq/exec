import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEvent, SeqCounter, toolResult } from '../src/core/events.js';

test('event has confirmed phase and payload', () => {
  const ev = makeEvent({
    type: 'tool_result',
    payload: toolResult('t1', true, '3 lines changed'),
    sessionId: 's',
    turnId: 1,
    seq: 42,
    brain: 'claude-code',
    phase: 'confirmed',
  });
  assert.equal(ev.type, 'tool_result');
  assert.equal(ev.phase, 'confirmed');
  assert.equal(ev.payload.ok, true);
  assert.equal(ev.seq, 42);
});

test('seq monotonic', () => {
  const s = new SeqCounter();
  assert.deepEqual([s.next(), s.next(), s.next()], [0, 1, 2]);
});
