import { expect, test } from 'vitest';

import type { ChangeEntry } from '../../../../../entities/workspace/model/files.js';
import type { UnsavedWorkspaceChange } from '../../../../../entities/workspace-tab/model/state.js';
import {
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
