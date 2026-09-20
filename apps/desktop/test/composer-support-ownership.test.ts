import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { collapsesOnFocusOut } from '../ui/features/conversations/composer/model/focus.js';

const read = (path: string): string => readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

test('narrow Composer support ports load in Node without presentation or terminal runtime', async () => {
  const context = await import('../ui/features/conversations/composer/context/public.js');
  const expandable = await import('../ui/features/conversations/composer/expandable/public.js');
  const target = await import('../ui/features/conversations/session-target-public.js');

  assert.equal(typeof context.withContext, 'function');
  assert.equal(typeof expandable.useExpandableComposer, 'function');
  assert.equal(typeof target.resolveSessionTarget, 'function');
  assert.equal(collapsesOnFocusOut(null, () => false), false);
});

test('Composer support is final-owned', () => {
  const context = read('features/conversations/composer/model/context.ts');
  const focus = read('features/conversations/composer/model/focus.ts');
  const expandable = read('features/conversations/composer/hooks/useExpandableComposer.ts');
  const contextPort = read('features/conversations/composer/context/public.ts');
  const targetPort = read('features/conversations/session-target-public.ts');

  for (const source of [context, focus, expandable]) {
    assert.ok(source.split('\n').length < 200);
    assert.doesNotMatch(source, /console\//);
  }
  assert.match(contextPort, /model\/context/);
  assert.match(targetPort, /model\/session-target/);
});

test('Composer support consumers use narrow final ports', () => {
  for (const path of [
    'features/reviews/composer/useReviewFindingComposerAction.ts',
    'features/voice/runtime/useVoiceTranscriptDelivery.ts',
    'features/goals/editor/composer/PlanComposer.tsx',
    'features/workspace/documents/markdown/composer/MarkdownDocumentComposer.tsx',
  ]) {
    const source = read(path);
    assert.doesNotMatch(source, /console\/(?:composer-context|session-target|useExpandableComposer)/);
  }
  assert.match(read('features/reviews/composer/useReviewFindingComposerAction.ts'), /conversations\/composer\/context\/public/);
  assert.match(read('features/voice/runtime/useVoiceTranscriptDelivery.ts'), /conversations\/(?:composer\/context\/public|session-target-public)/);
  assert.match(read('features/goals/editor/composer/PlanComposer.tsx'), /conversations\/composer\/expandable\/public/);
  assert.match(read('features/workspace/documents/markdown/composer/MarkdownDocumentComposer.tsx'), /conversations\/composer\/expandable\/public/);
});
