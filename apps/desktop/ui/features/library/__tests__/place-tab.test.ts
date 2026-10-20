import { expect, test } from 'vitest';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { newArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import { openDraftMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import { openEditTab } from '../../../entities/workspace-tab/model/file-tabs.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import { placeLibraryTab } from '../model/place-tab.js';

test('opens a canvas alongside the current chat and reuses the same identity on repeated open', () => {
  const chat = createUntitledChat('tree-a');
  const canvas = newCanvasTab({ threadId: 'tree-a', projectId: 'canvas-a', slug: 'flow', title: 'Flow' });
  const first = placeLibraryTab({ tabs: [chat], activeId: chat.id }, canvas, 'tree-a');
  expect(first.state.activeId).toBe(chat.id);
  expect(first.tabId).toBe(canvas.id);
  const reopened = placeLibraryTab(first.state, newCanvasTab({ ...canvas }), 'tree-a');
  expect(reopened.state.tabs).toHaveLength(2);
  expect(reopened.tabId).toBe(canvas.id);
});

test('preserves unsaved Markdown text when reopening its draft from Library', () => {
  const state = openDraftMarkdownTab(emptyWorkspaceTabs(), 'tree-a');
  const draft = state.tabs[0]!;
  const placed = placeLibraryTab(state, draft, 'tree-a');
  expect(placed.state.tabs.find(tab => tab.id === draft.id)).toBe(draft);
  expect(placed.state.tabs).toHaveLength(2);
  expect(placed.state.activeId).not.toBe(draft.id);
});

test('same slug with different artifact identities remains two separate items alongside a primary chat tab', () => {
  const first = newArtifactTab({ threadId: 'tree-a', artifactId: 'saved', slug: 'demo', title: 'Saved' });
  const second = newArtifactTab({ threadId: 'tree-a', artifactId: 'draft', slug: 'demo', title: 'Draft', draft: true });
  const placed = placeLibraryTab({ tabs: [first], activeId: first.id }, second, 'tree-a');
  expect(placed.state.tabs.filter(tab => tab.kind === 'artifact')).toHaveLength(2);
  expect(placed.tabId).toBe(second.id);
  const primary = placed.state.tabs.find(tab => tab.id === placed.state.activeId);
  expect(primary?.kind).toBe('chat');
});

test('hydrates a restored file in the secondary pane while retaining the existing tab identity', () => {
  const state = openEditTab(emptyWorkspaceTabs(), { name: 'config.json', path: '/tree/config.json' });
  const tab = state.tabs[0]!;
  if (tab.kind !== 'edit') throw new Error('Expected file');
  const placed = placeLibraryTab(state, { ...tab, id: 'new-read', content: '{}', savedContent: '{}' }, 'tree-a');
  expect(placed.tabId).toBe(tab.id);
  expect(placed.state.tabs.find(value => value.id === tab.id)).toMatchObject({ content: '{}', dirty: false });
  const modified = { ...tab, content: 'unsaved', savedContent: '{}', dirty: true };
  const dirty = placeLibraryTab({ tabs: [modified], activeId: modified.id }, { ...tab, content: 'disk' }, 'tree-a');
  expect(dirty.state.tabs.find(value => value.id === tab.id)).toMatchObject({ content: 'unsaved', dirty: true });
});
