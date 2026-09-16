import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  isLoopsRoute,
  loopRoute,
  parseLoopsRoute,
  projectLoopsRoute,
} from '../route.js';

test('routes round-trip and an unknown one lands nowhere', () => {
  assert.deepEqual(parseLoopsRoute('loops'), { kind: 'index', projectId: null });
  assert.deepEqual(parseLoopsRoute(projectLoopsRoute('repository-1')), {
    kind: 'index',
    projectId: 'repository-1',
  });
  assert.deepEqual(parseLoopsRoute('loop-new'), { kind: 'new' });
  assert.deepEqual(parseLoopsRoute(loopRoute('loop_1')), {
    kind: 'loop',
    loopId: 'loop_1',
    tab: 'overview',
  });
  assert.deepEqual(parseLoopsRoute(loopRoute('loop_1', 'runs')), {
    kind: 'loop',
    loopId: 'loop_1',
    tab: 'runs',
  });
  for (const unknown of ['plans', 'home', 'loop:', 'loops:project:', 'constructor', '__proto__', 'toString']) {
    assert.equal(parseLoopsRoute(unknown), null, `${unknown} must not resolve`);
    assert.equal(isLoopsRoute(unknown), false);
  }
});
