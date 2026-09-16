/**
 * The two pure modules the plan surface's safety and toolbar rest on.
 *
 * Neither touches React, Tauri, a clock, or a repository, which is the point:
 * the risky logic must be provable without a harness.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  classifyAgentEdit,
  exceedsPlanBodyLimit,
  firstHeading,
  MAX_PLAN_BODY_BYTES,
} from '../ui/features/plans/editor/model/plan-append.js';
import {
  insertLink,
  toggleInlineMark,
  toggleLinePrefix,
} from '../ui/features/workspace/documents/canvas/markdown-ops.js';

const PLAN = '# Plan\n\nThe ledger must survive a restart.\n\n## Implementation\n\n- [ ] Schema\n';

test('a pure suffix addition classifies as an append', () => {
  const added = '\n## Rollout risks\n\nNo batch boundary.\n';
  const result = classifyAgentEdit(PLAN, PLAN + added);
  assert.deepEqual(result, { kind: 'append', at: PLAN.length, text: added });
});

test('an addition inside the document classifies as an insert that reproduces it', () => {
  const at = PLAN.indexOf('## Implementation');
  const next = PLAN.slice(0, at) + '## Constraints\n\nOne writer.\n\n' + PLAN.slice(at);
  const result = classifyAgentEdit(PLAN, next);
  assert.equal(result.kind, 'insert');
  assert.ok(result.kind === 'insert');
  // The exact split point is an implementation detail when text repeats; the
  // contract is that applying the splice reproduces the agent's document.
  assert.equal(PLAN.slice(0, result.at) + result.text + PLAN.slice(result.at), next);
});

test('changing any existing byte classifies as a rewrite', () => {
  const next = PLAN.replace('must survive', 'should survive') + '\n## Extra\n';
  assert.deepEqual(classifyAgentEdit(PLAN, next), { kind: 'rewrite' });
});

test('trailing whitespace normalisation classifies as a rewrite', () => {
  const baseline = 'line one   \nline two\n';
  const next = 'line one\nline two\nline three\n';
  assert.deepEqual(
    classifyAgentEdit(baseline, next),
    { kind: 'rewrite' },
    'conservative on purpose: the person sees a diff instead of a silent edit',
  );
});

test('deleting content classifies as a rewrite', () => {
  assert.deepEqual(classifyAgentEdit(PLAN, PLAN.replace('- [ ] Schema\n', '')), { kind: 'rewrite' });
});

test('an unchanged document is not an append of nothing', () => {
  assert.deepEqual(classifyAgentEdit(PLAN, PLAN), { kind: 'unchanged' });
});

test('the body limit matches what the native writer will actually accept', () => {
  // If this drifts from MAX_BODY_BYTES in exec-domain/src/exec/types.rs, the editor
  // accepts content that can never be saved.
  const rustSource = readFileSync(
    new URL('../src-tauri/crates/exec-domain/src/exec/types.rs', import.meta.url),
    'utf8',
  );
  const declared = rustSource.match(/const MAX_BODY_BYTES:\s*usize\s*=\s*([\d_]+)/)?.[1];
  assert.ok(declared, 'the native limit must be discoverable');
  assert.equal(Number(declared.replace(/_/g, '')), MAX_PLAN_BODY_BYTES);
});

test('the body limit counts UTF-8 bytes, not characters', () => {
  const justUnder = 'a'.repeat(MAX_PLAN_BODY_BYTES);
  assert.equal(exceedsPlanBodyLimit(justUnder), false);
  assert.equal(exceedsPlanBodyLimit(`${justUnder}a`), true);

  // Every emoji is four UTF-8 bytes but two UTF-16 units, so a character count
  // would pass this and the native writer would then refuse it.
  const multibyte = '🙂'.repeat(MAX_PLAN_BODY_BYTES / 4);
  assert.equal(multibyte.length, MAX_PLAN_BODY_BYTES / 2, 'shorter by character count');
  assert.equal(exceedsPlanBodyLimit(multibyte), false, 'exactly at the limit');
  assert.equal(exceedsPlanBodyLimit(`${multibyte}🙂`), true, 'and one over it');
});

test('two appends in a row each classify against their own baseline', () => {
  const first = PLAN + '\n## One\n';
  assert.equal(classifyAgentEdit(PLAN, first).kind, 'append');
  assert.equal(classifyAgentEdit(first, first + '\n## Two\n').kind, 'append');
  assert.equal(
    classifyAgentEdit(PLAN, first + '\n## Two\n').kind,
    'append',
    'a stale baseline still refuses to hide a modification',
  );
});

test('the appended section is named from its first heading', () => {
  assert.equal(firstHeading('\n## Rollout risks\n\nBody.\n'), 'Rollout risks');
  assert.equal(firstHeading('Just prose with no heading.\n'), null);
});

test('bold is idempotent', () => {
  const start = { text: 'make this bold', from: 10, to: 14 };
  const bolded = toggleInlineMark(start, '**');
  assert.equal(bolded.text, 'make this **bold**');
  assert.equal(bolded.text.slice(bolded.from, bolded.to), 'bold');
  assert.deepEqual(toggleInlineMark(bolded, '**'), start);
});

test('bold with no selection wraps the word under the caret', () => {
  const result = toggleInlineMark({ text: 'one two three', from: 5, to: 5 }, '**');
  assert.equal(result.text, 'one **two** three');
});

test('a heading replaces the heading already on the line', () => {
  const asH1 = toggleLinePrefix({ text: 'Title', from: 0, to: 0 }, '# ');
  assert.equal(asH1.text, '# Title');
  const asH2 = toggleLinePrefix(asH1, '## ');
  assert.equal(asH2.text, '## Title', 'one action, not two');
  assert.equal(toggleLinePrefix(asH2, '## ').text, 'Title', 'toggling the same level removes it');
});

test('a list applies across every touched line and numbers ordered items', () => {
  const source = { text: 'alpha\nbeta\ngamma', from: 0, to: 16 };
  assert.equal(toggleLinePrefix(source, '- ').text, '- alpha\n- beta\n- gamma');
  assert.equal(toggleLinePrefix(source, '1. ').text, '1. alpha\n2. beta\n3. gamma');
});

test('a task item is distinct from a plain bullet', () => {
  const task = toggleLinePrefix({ text: 'ship it', from: 0, to: 0 }, '- [ ] ');
  assert.equal(task.text, '- [ ] ship it');
  assert.equal(toggleLinePrefix(task, '- ').text, '- ship it', 'a task downgrades to a bullet');
  assert.equal(toggleLinePrefix(task, '- [ ] ').text, 'ship it', 'and toggles off cleanly');
});

test('a link leaves the caret inside the empty url', () => {
  const result = insertLink({ text: 'see docs', from: 4, to: 8 });
  assert.equal(result.text, 'see [docs]()');
  assert.equal(result.from, result.text.length - 1);
  assert.equal(result.to, result.from, 'collapsed caret, ready to type or paste');
});
