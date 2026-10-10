import assert from 'node:assert/strict';
import { test } from 'vitest';
import { diffBreadcrumb, diffModelUris } from '../model/diff-contracts.js';
import { originalPathForChange } from '../useOpenWorkspaceDiff.js';


test('a rename reads the original side from its previous HEAD path', () => {
  assert.equal(originalPathForChange({
    path: 'new name.ts',
    previousPath: 'old name.ts',
    status: 'R',
    additions: 1,
    deletions: 0,
  }), 'old name.ts');
});

test('diff models are stable per file and isolated by side', () => {
  const first = diffModelUris('/worktrees/one', 'src/a b.ts');
  const again = diffModelUris('/worktrees/one', 'src/a b.ts');
  const other = diffModelUris('/worktrees/one', 'src/b.ts');

  assert.deepEqual(first, again);
  assert.notEqual(first.original, first.modified);
  assert.notEqual(first.original, other.original);
  assert.match(first.original, /^exec-diff:\/\/original\//);
  assert.match(first.modified, /^exec-diff:\/\/modified\//);
});

test('the diff breadcrumb preserves the complete normalized path', () => {
  assert.deepEqual(diffBreadcrumb('apps/desktop/ui/entities/workspace/model/workspace.ts'), {
    directories: ['apps', 'desktop', 'ui', 'entities', 'workspace', 'model'],
    fileName: 'workspace.ts',
    fileType: 'TS',
  });
  assert.deepEqual(diffBreadcrumb('apps\\desktop\\package.json'), {
    directories: ['apps', 'desktop'],
    fileName: 'package.json',
    fileType: 'JSON',
  });
});
