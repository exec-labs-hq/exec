import assert from 'node:assert/strict';
import { test } from 'vitest';

import { openEditTab, updateEditTab } from '../../../../entities/workspace-tab/model/file-tabs.js';
import { openDiffTab, updateDiffTab } from '../../../../entities/workspace-tab/model/diff-tabs.js';
import { openMarkdownTab } from '../../../../entities/workspace-tab/model/markdown-tabs.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { openUnsavedWorkspaceChange } from '../useOpenUnsavedWorkspaceChange.js';

const change = {
  path: 'src/example.ts', absolutePath: '/worktree/src/example.ts', title: 'example.ts', tabId: 'source',
  additions: 1, deletions: 0,
};

test('unsaved changes retain saved text, dirty state, language, and syntax errors', () => {
  let state: WorkspaceTabsState = openEditTab({ tabs: [], activeId: '' }, {
    name: 'example.ts', path: change.absolutePath,
  });
  const sourceId = state.activeId;
  state = updateEditTab(state, change.absolutePath, {
    content: 'next', savedContent: 'saved', language: 'typescript', hasErrors: true,
  });
  state = openUnsavedWorkspaceChange(state, { ...change, tabId: sourceId }, '/worktree');
  const diff = state.tabs.find((tab) => tab.kind === 'diff');

  assert.deepEqual(diff && {
    original: diff.original, content: diff.content, savedContent: diff.savedContent,
    language: diff.language, dirty: diff.dirty, hasErrors: diff.hasErrors, mode: diff.mode,
  }, {
    original: 'saved', content: 'next', savedContent: 'saved', language: 'typescript',
    dirty: true, hasErrors: true, mode: 'diff',
  });
});

test('markdown and unloaded source tabs preserve their existing semantics', () => {
  let markdown = openMarkdownTab({ tabs: [], activeId: '' }, {
    name: 'notes.md', path: '/worktree/notes.md', threadId: 'thread-1', content: 'draft',
    metadata: {
      path: '/worktree/notes.md', name: 'notes.md', size: 5, modifiedAt: 1,
      language: 'md', contentKind: 'text', mode: 'editable',
    },
  });
  markdown = openUnsavedWorkspaceChange(markdown, {
    ...change, tabId: markdown.activeId, path: 'notes.md', absolutePath: '/worktree/notes.md', title: 'notes.md',
  }, '/worktree');
  const markdownDiff = markdown.tabs.find((tab) => tab.kind === 'diff');
  assert.equal(markdownDiff?.language, 'md');
  assert.equal(markdownDiff?.hasErrors, false);

  let unloaded = openDiffTab({ tabs: [], activeId: '' }, {
    name: 'unloaded.ts', path: '/worktree/unloaded.ts', relPath: 'unloaded.ts', worktreePath: '/worktree',
  });
  const activeId = unloaded.activeId;
  unloaded = openUnsavedWorkspaceChange(unloaded, { ...change, tabId: activeId }, '/worktree');
  assert.equal(unloaded.tabs.length, 1);
  assert.equal(unloaded.activeId, activeId);
});
