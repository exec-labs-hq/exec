import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { diffBreadcrumb, diffModelUris, originalPathForChange } from '../ui/console/diff-contracts.js';

const diffViewSource = readFileSync(new URL('../ui/console/editor/DiffView.tsx', import.meta.url), 'utf8');
const mainSource = readFileSync(new URL('../ui/console/main.tsx', import.meta.url), 'utf8');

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

test('the diff viewer and loader use the identity contracts', () => {
  assert.match(diffViewSource, /originalModelPath=\{modelUris\.original\}/);
  assert.match(diffViewSource, /modifiedModelPath=\{modelUris\.modified\}/);
  assert.doesNotMatch(diffViewSource, /keepCurrentOriginalModel|keepCurrentModifiedModel/);
  assert.match(mainSource, /const originalPath = originalPathForChange\(change\)/);
  assert.match(mainSource, /getGitFileAtHead\(activeThread\.worktreePath, originalPath\)/);
});

test('the diff breadcrumb preserves the complete normalized path', () => {
  assert.deepEqual(diffBreadcrumb('apps/desktop/ui/console/workspace-model.ts'), {
    directories: ['apps', 'desktop', 'ui', 'console'],
    fileName: 'workspace-model.ts',
    fileType: 'TS',
  });
  assert.deepEqual(diffBreadcrumb('apps\\desktop\\package.json'), {
    directories: ['apps', 'desktop'],
    fileName: 'package.json',
    fileType: 'JSON',
  });
});

test('the diff toolbar has no viewed state or filled filename pill', () => {
  assert.doesNotMatch(diffViewSource, /\bviewed\b/i);
  assert.doesNotMatch(diffViewSource, /bg-muted[^\n]+tab\.relPath/);
  assert.match(diffViewSource, /aria-label="File path"/);
  assert.match(diffViewSource, /breadcrumb\.directories/);
  assert.match(diffViewSource, /breadcrumb\.fileName/);
});
