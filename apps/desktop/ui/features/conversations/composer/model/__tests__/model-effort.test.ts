import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { HarnessModel } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import {
  defaultModelEffort,
  modelEffortLabel,
  modelEfforts,
  nextModelEffort,
  resolveModelEffort,
  stepModelEffort,
} from '../model-effort.js';

const model = (id: string, efforts: string[], defaultEffort?: string): HarnessModel => ({
  id,
  displayName: id,
  isDefault: false,
  ...(efforts.length > 0 ? { efforts: efforts.map((effort) => ({ id: effort })) } : {}),
  ...(defaultEffort ? { defaultEffort } : {}),
});

// Ladders observed from `codex app-server` `model/list` on codex-cli 0.153.4.
const SOL = model('gpt-5.6-sol', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], 'low');
const LUNA = model('gpt-5.6-luna', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium');
const PLAIN = model('some-model', []);

test('a ladder is whatever the harness reported, however long that is', () => {
  assert.equal(modelEfforts(SOL).length, 6);
  assert.equal(modelEfforts(LUNA).length, 5);
  // Absent is not empty-by-guess: a harness that reports no rungs has no dial,
  // and nothing is inferred from the model id.
  assert.deepEqual(modelEfforts(PLAIN), []);
  assert.deepEqual(modelEfforts(null), []);
});

test('a rung shipped after this build still reads as a word', () => {
  assert.equal(modelEffortLabel('xhigh'), 'Extra high');
  assert.equal(modelEffortLabel('ultra'), 'Ultra');
  assert.equal(modelEffortLabel('beyond-ultra'), 'Beyond ultra');
});

test("a ladder opens on the harness's own default, not on a rung Exec preferred", () => {
  // `gpt-6-astra` really does default to `low`. Opening on `medium` would both
  // misreport the model and, now that the choice is sent, silently pay for a
  // rung nobody asked for.
  assert.equal(defaultModelEffort(SOL), 'low');
  assert.equal(defaultModelEffort(LUNA), 'medium');
  // Only where a harness declares nothing does Exec choose, and it prefers the
  // rung every vendor ships as its own default.
  assert.equal(defaultModelEffort(model('m', ['low', 'medium', 'high'])), 'medium');
  assert.equal(defaultModelEffort(model('m', ['fast', 'slow'])), 'fast');
  assert.equal(defaultModelEffort(PLAIN), null);
});

test('clicking climbs one rung and wraps, so the whole ladder is reachable', () => {
  const rungs = modelEfforts(SOL);
  assert.equal(nextModelEffort(rungs, 'high'), 'xhigh');
  assert.equal(nextModelEffort(rungs, 'max'), 'ultra');
  assert.equal(nextModelEffort(rungs, 'ultra'), 'low');
});

test('an arrow key is a direction, so it stops at the ends instead of wrapping', () => {
  const rungs = modelEfforts(SOL);
  assert.equal(stepModelEffort(rungs, 'ultra', 1), 'ultra');
  assert.equal(stepModelEffort(rungs, 'low', -1), 'low');
  assert.equal(stepModelEffort(rungs, 'xhigh', 1), 'max');
});

test('effort is remembered per model and never carried onto a model that lacks the rung', () => {
  const chosen = { 'gpt-5.6-sol': 'ultra' };
  assert.equal(resolveModelEffort(chosen, SOL).effort, 'ultra');
  // A model that has never been touched opens on its own default.
  assert.equal(resolveModelEffort(chosen, LUNA).effort, 'medium');
  // `ultra` is not on Luna's ladder, so it is not a rung there.
  assert.equal(resolveModelEffort({ 'gpt-5.6-luna': 'ultra' }, LUNA).effort, 'medium');
  assert.equal(resolveModelEffort(chosen, PLAIN).effort, null);
});
