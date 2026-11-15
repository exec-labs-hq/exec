import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkExecUi } from '../src/exec-ui/check.js';
import { intelligentUiDeveloperInstructions } from '../src/harness-host/mcp/intelligentUiInstructions.js';

test('checkExecUi accepts valid raw and fenced lessons and interactive views', () => {
  const examples = checkExecUi(intelligentUiDeveloperInstructions());
  assert.equal(examples.ok, true);
  assert.equal(examples.views, 2);
  assert.equal(examples.lessons, 1);
  assert.equal(examples.scenes, 2);
  assert.deepEqual(examples.diagnostics, []);
  assert.deepEqual(examples.states, ['seats', 'distance']);
});

test('checkExecUi catches unclosed fences, unclosed tags/blocks, empty scenes, and silent drops', () => {
  const unclosedFence = checkExecUi('Intro.\n```exec-ui\n<card title="Cut"><text>Hi</text></card>');
  assert.equal(unclosedFence.ok, false);
  assert.ok(unclosedFence.diagnostics.includes('Unclosed exec-ui code fence'));

  const unclosedCard = checkExecUi('<card title="Open"><text>Inside</text>');
  assert.equal(unclosedCard.ok, false);
  assert.ok(unclosedCard.diagnostics.includes('Unclosed <card> element'));

  const unclosedIf = checkExecUi('{@state a = true}\n{#if a}<text>Yes</text>');
  assert.equal(unclosedIf.ok, false);
  assert.ok(unclosedIf.diagnostics.includes('Unclosed {#if} block'));

  const emptyScene = checkExecUi('<lesson title="T"><scene say="   "></scene></lesson>');
  assert.equal(emptyScene.ok, false);
  assert.ok(emptyScene.diagnostics.includes('scene say must not be empty'));
  assert.ok(emptyScene.diagnostics.includes('scene has no visual content'));

  const badGraphAndTag = checkExecUi('<script>alert(1)</script><graph nodes={["a"]} edges={[["a", "b"]]}/>');
  assert.equal(badGraphAndTag.ok, false);
  assert.ok(badGraphAndTag.diagnostics.includes('Unknown element script'));
  assert.ok(badGraphAndTag.diagnostics.includes('graph edge references unknown node b'));
});
