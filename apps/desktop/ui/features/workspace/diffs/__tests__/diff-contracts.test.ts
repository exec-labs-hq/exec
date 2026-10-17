import assert from 'node:assert/strict';
import { test } from 'vitest';
import { diffBreadcrumb, diffModelUris } from '../model/diff-contracts.js';
import { originalPathForChange } from '../useOpenWorkspaceDiff.js';
import ts from 'typescript';
import { Uri } from 'monaco-editor';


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

test('Monaco diff identities remain addressable by TypeScript diagnostics after URI parsing', () => {
  const uris = diffModelUris('/workspace/.exec-threads/repo-1/wt-main', 'src/index.ts');
  const scripts = new Map(Object.values(uris).map((uri) => [Uri.parse(uri).toString(), 'export const value = 1;']));
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({ noLib: true, allowNonTsExtensions: true }),
    getScriptFileNames: () => [...scripts.keys()],
    getScriptVersion: () => '1',
    getScriptSnapshot: (name) => {
      const content = scripts.get(name);
      return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content);
    },
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => '',
    fileExists: (name) => scripts.has(name),
    readFile: (name) => scripts.get(name),
  });
  try {
    for (const name of scripts.keys()) assert.deepEqual(service.getSyntacticDiagnostics(name), []);
  } finally { service.dispose(); }
});
