import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BoundedBindingGenerations,
  MAX_RETAINED_BINDING_GENERATIONS,
} from '../src/harness-host/bindingGenerations.js';

test('retired binding generations are capped without evicting a live session', () => {
  const generations = new BoundedBindingGenerations();
  const active = new Set(['live-session']);
  assert.equal(generations.next('live-session', active), 1);
  for (let index = 0; index < MAX_RETAINED_BINDING_GENERATIONS + 50; index += 1) {
    generations.next(`retired-${index}`, active);
  }

  assert.ok(generations.size <= MAX_RETAINED_BINDING_GENERATIONS);
  assert.equal(generations.next('live-session', active), 2);
});
