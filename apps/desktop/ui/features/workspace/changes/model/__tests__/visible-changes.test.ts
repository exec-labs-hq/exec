import { expect, test } from 'vitest';

import type { ChangeEntry } from '../../../../../entities/workspace/model/files.js';
import type { UnsavedWorkspaceChange } from '../../../../../entities/workspace-tab/model/state.js';
import {
  buildWorkspaceChangesTree,
  groupVisibleWorkspaceChanges,
  visibleWorkspaceChanges,
} from '../visible-changes.js';

const unsaved: UnsavedWorkspaceChange[] = [
  {
    path: 'src/draft.ts', absolutePath: '/repo/src/draft.ts', title: 'draft.ts', tabId: 'tab-1', additions: 1, deletions: 0,
  },
  {
    path: 'README.md', absolutePath: '/repo/README.md', title: 'README.md', tabId: 'tab-2', additions: 2, deletions: 1,
  },
];

const changes: ChangeEntry[] = [
  { path: 'README.md', status: 'M', additions: 2, deletions: 1 },
  { path: 'src/draft.ts', status: 'A', additions: 1, deletions: 0 },
  { path: 'src/saved.ts', status: 'D', additions: 0, deletions: 3 },
];

test('keeps sorted unsaved rows first and excludes their saved Git duplicates', () => {
  const beforeUnsaved = structuredClone(unsaved);
  const beforeChanges = structuredClone(changes);

  const visible = visibleWorkspaceChanges(unsaved, changes);

  expect(visible.map((change) => `${change.source}:${change.path}`)).toEqual([
    'unsaved:src/draft.ts',
    'unsaved:README.md',
    'git:src/saved.ts',
  ]);
  expect(visible[0]?.status).toBe('A');
  expect(unsaved).toEqual(beforeUnsaved);
  expect(changes).toEqual(beforeChanges);
});

test('groups rows in first-seen folder order without changing row order', () => {
  const groups = groupVisibleWorkspaceChanges(visibleWorkspaceChanges(unsaved, changes));

  expect(Object.keys(groups)).toEqual(['src', '.']);
  expect(groups.src?.map((change) => change.path)).toEqual(['src/draft.ts', 'src/saved.ts']);
  expect(groups['.']?.map((change) => change.path)).toEqual(['README.md']);
});

test('builds true nested directory hierarchy with folders before files', () => {
  const tree = buildWorkspaceChangesTree(visibleWorkspaceChanges(unsaved, [
    ...changes,
    { path: 'apps/desktop/ui/App.tsx', status: 'M', additions: 5, deletions: 0 },
    { path: 'apps/desktop/package.json', status: 'M', additions: 1, deletions: 1 },
    { path: 'packages/core/src/index.ts', status: 'A', additions: 10, deletions: 0 },
  ]));

  // Root level: folders 'apps', 'packages', 'src', then file 'README.md'
  expect(tree.map((node) => ({ kind: node.kind, name: node.name, path: node.path }))).toEqual([
    { kind: 'folder', name: 'apps', path: 'apps' },
    { kind: 'folder', name: 'packages', path: 'packages' },
    { kind: 'folder', name: 'src', path: 'src' },
    { kind: 'file', name: 'README.md', path: 'README.md' },
  ]);

  // Under 'apps': folder 'desktop'
  const apps = tree[0];
  expect(apps).toBeDefined();
  if (!apps || apps.kind !== 'folder') throw new Error('Expected apps to be a folder');
  expect(apps.children.map((n) => ({ kind: n.kind, name: n.name, path: n.path }))).toEqual([
    { kind: 'folder', name: 'desktop', path: 'apps/desktop' },
  ]);

  // Under 'apps/desktop': folder 'ui' before file 'package.json'
  const desktop = apps.children[0];
  if (!desktop || desktop.kind !== 'folder') throw new Error('Expected desktop to be a folder');
  expect(desktop.children.map((n) => ({ kind: n.kind, name: n.name, path: n.path }))).toEqual([
    { kind: 'folder', name: 'ui', path: 'apps/desktop/ui' },
    { kind: 'file', name: 'package.json', path: 'apps/desktop/package.json' },
  ]);

  // Under 'apps/desktop/ui': file 'App.tsx'
  const ui = desktop.children[0];
  if (!ui || ui.kind !== 'folder') throw new Error('Expected ui to be a folder');
  expect(ui.children.map((n) => ({ kind: n.kind, name: n.name, path: n.path }))).toEqual([
    { kind: 'file', name: 'App.tsx', path: 'apps/desktop/ui/App.tsx' },
  ]);

  // Under 'packages': folder 'core' -> folder 'src' -> file 'index.ts'
  const packages = tree[1];
  if (!packages || packages.kind !== 'folder') throw new Error('Expected packages to be a folder');
  const core = packages.children[0];
  if (!core || core.kind !== 'folder') throw new Error('Expected core to be a folder');
  expect(core.path).toBe('packages/core');
  const coreSrc = core.children[0];
  if (!coreSrc || coreSrc.kind !== 'folder') throw new Error('Expected coreSrc to be a folder');
  expect(coreSrc.path).toBe('packages/core/src');
  expect(coreSrc.children.map((n) => ({ kind: n.kind, name: n.name, path: n.path }))).toEqual([
    { kind: 'file', name: 'index.ts', path: 'packages/core/src/index.ts' },
  ]);

  // Under 'src': files 'draft.ts' and 'saved.ts'
  const src = tree[2];
  if (!src || src.kind !== 'folder') throw new Error('Expected src to be a folder');
  expect(src.children.map((n) => ({ kind: n.kind, name: n.name, path: n.path }))).toEqual([
    { kind: 'file', name: 'draft.ts', path: 'src/draft.ts' },
    { kind: 'file', name: 'saved.ts', path: 'src/saved.ts' },
  ]);
});
