/**
 * How Codex thread items read as activity rows.
 *
 * `sleep` is a first-class `ThreadItem` in the Codex app-server schema
 * ("Display item emitted by the interruptible `clock.sleep` tool"), carrying only
 * `{ id, type, durationMs }`. With nothing to expand, its label is the whole row,
 * so it must say what happened instead of reading as an opaque "Performed sleep".
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { mapItemToActivity } from '../src/harness-host/packs/codex/capabilities.js';
import type { CodexThreadItem } from '../src/harness-host/packs/codex/protocol.js';

const sleepItem = (durationMs?: number): CodexThreadItem => ({
  id: 'call_1',
  type: 'sleep',
  ...(durationMs === undefined ? {} : { durationMs }),
});

test('a sleep item names how long the agent waited', () => {
  assert.deepEqual(mapItemToActivity(sleepItem(45_000)), { label: 'Slept for 45s' });
});

test('sleep durations read in the largest natural unit', () => {
  assert.equal(mapItemToActivity(sleepItem(400))?.label, 'Slept for 400ms');
  assert.equal(mapItemToActivity(sleepItem(1_000))?.label, 'Slept for 1s');
  assert.equal(mapItemToActivity(sleepItem(120_000))?.label, 'Slept for 2m');
  assert.equal(mapItemToActivity(sleepItem(90_000))?.label, 'Slept for 1m 30s');
});

test('a sleep item without a usable duration still reads as sleep, not as a guess', () => {
  assert.equal(mapItemToActivity(sleepItem())?.label, 'Slept');
  assert.equal(mapItemToActivity({ ...sleepItem(), durationMs: -5 })?.label, 'Slept');
  assert.equal(mapItemToActivity({ ...sleepItem(), durationMs: Number.NaN })?.label, 'Slept');
});

test('an item type Exec has not learned keeps the plain generic label', () => {
  assert.equal(
    mapItemToActivity({ id: 'q1', type: 'quantumEntanglement' })?.label,
    'Performed quantum entanglement',
  );
});
