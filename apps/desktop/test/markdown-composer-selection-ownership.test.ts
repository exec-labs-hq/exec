import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

test('Markdown composer consumes the final bounded harness-selection port', () => {
  const selection = read('features/conversations/composer/selection/useHarnessSelection.ts');
  const port = read('features/conversations/composer/selection/public.ts');
  const composer = read('features/workspace/documents/markdown/composer/MarkdownDocumentComposer.tsx');
  const header = read('features/workspace/documents/markdown/composer/components/DocumentComposerHeader.tsx');

  assert.match(selection, /useReadyHarnesses/);
  assert.match(selection, /getHarnessModels\(threadId, forHarnessId\)/);
  assert.match(selection, /rememberHarnessModels\(forHarnessId, result\.models\)/);
  assert.match(selection, /setModelId\(''\)/);
  assert.match(selection, /\.catch\(\(\) => setFailedFor\(forHarnessId\)\)/);
  assert.doesNotMatch(selection, /console\//);
  assert.match(port, /useHarnessSelection/);
  for (const source of [composer, header]) {
    assert.match(source, /conversations\/composer\/selection\/public\.js/);
    assert.doesNotMatch(source, /console\/harness-selection/);
  }
});
