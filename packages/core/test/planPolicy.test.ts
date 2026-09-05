import assert from 'node:assert/strict';
import test from 'node:test';

import {
  evaluatePlanToolCall,
  evaluateShellCommand,
} from '../src/harness-host/planPolicy.js';

test('plan policy allows repository reads and read-only git commands', () => {
  assert.equal(evaluatePlanToolCall('Read', { path: 'src/main.ts' }).outcome, 'allow');
  assert.equal(evaluateShellCommand('git diff -- src/main.ts').outcome, 'allow');
  assert.equal(evaluateShellCommand('rg storage apps/desktop').outcome, 'allow');
});

test('plan policy denies writes, chaining, and mutating git commands', () => {
  assert.equal(evaluatePlanToolCall('apply_patch', {}).outcome, 'deny');
  assert.equal(evaluateShellCommand('rg plan . > result.txt').outcome, 'deny');
  assert.equal(evaluateShellCommand('git checkout main').outcome, 'deny');
  assert.equal(evaluateShellCommand('find . -delete').outcome, 'deny');
});

test('plan policy denies unknown tools by default', () => {
  assert.equal(
    evaluatePlanToolCall('fetch', { url: 'https://example.com' }).outcome,
    'deny',
  );
});

test('plan policy confines reads to the repository and rejects private or unbounded inputs', () => {
  assert.equal(evaluatePlanToolCall('Read', { path: '../outside' }, undefined, '/repo').outcome, 'deny');
  assert.equal(evaluatePlanToolCall('Read', { path: '/repo/src/main.ts' }, undefined, '/repo').outcome, 'allow');
  assert.equal(evaluateShellCommand('cat ~/.ssh/id_rsa', undefined, '/repo').outcome, 'deny');
  assert.equal(evaluateShellCommand('cat .env', undefined, '/repo').outcome, 'deny');
  assert.equal(evaluateShellCommand('tail -f app.log', undefined, '/repo').outcome, 'deny');
  assert.equal(evaluateShellCommand('rg --hidden token .', undefined, '/repo').outcome, 'deny');
});
