import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

test('the canonical diff view is final-owned', () => {
  const adapter = read('features/workspace/components/WorkspaceTabContentAdapter.tsx');
  const view = read('features/workspace/diffs/components/DiffView.tsx');
  const editor = read('features/workspace/diffs/components/DiffEditorSurface.tsx');
  const lifecycle = read('features/workspace/diffs/hooks/useDiffEditorLifecycle.ts');
  const zone = read('features/workspace/diffs/hooks/useReviewFindingViewZone.tsx');
  const contracts = read('features/workspace/diffs/model/diff-contracts.ts');

  assert.match(adapter, /from '\.\.\/diffs\/public\.js'/);
  for (const [path, source] of [
    ['DiffView', view], ['DiffEditorSurface', editor], ['useDiffEditorLifecycle', lifecycle], ['useReviewFindingViewZone', zone],
  ] as const) {
    assert.ok(source.split('\n').length < 200, `${path} must remain bounded`);
    assert.doesNotMatch(source, /console\//, `${path} must not import Console`);
    assert.doesNotMatch(source, /shared\/ipc/, `${path} must not import the retired facade`);
  }
  assert.match(contracts, /exec-diff:\/\/original/);
  assert.match(contracts, /exec-diff:\/\/modified/);
  assert.match(editor, /originalModelPath=\{modelUris\.original\}/);
  assert.match(editor, /modifiedModelPath=\{modelUris\.modified\}/);
  assert.match(lifecycle, /KeyMod\.CtrlCmd \| instance\.KeyCode\.KeyS/);
  assert.match(zone, /changeViewZones/);
  assert.match(zone, /root\.unmount\(\)/);
});
