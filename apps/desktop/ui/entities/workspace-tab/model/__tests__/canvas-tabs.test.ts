import assert from 'node:assert/strict';
import { expect, test } from 'vitest';
import { isEditorSurface, newCanvasTab, openCanvasTab, updateCanvasTab } from '../canvas-tabs.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import { pruneWorkspaceTabs } from '../limits.js';
import { closeTab, type WorkspaceTabsState } from '../state.js';
import type { CanvasWorkspaceTab } from '../types.js';

const canvas = (projectId = 'project-1', threadId = 'thread-1'): CanvasWorkspaceTab => ({
  id: `canvas:${threadId}:${projectId}`, kind: 'canvas', title: 'Website',
  projectId, slug: 'website', threadId, pageId: 'page-2',
});
const chat = { id: 'chat-1', kind: 'chat' as const, title: 'Chat', sessionId: 'session-1',
  threadId: 'thread-1', harnessId: 'codex', selectedModelId: null };

test('a fresh canvas contains only the contracted durable identity', () => {
  const tab = newCanvasTab({ projectId: 'project-1', slug: 'website', threadId: 'thread-1', title: 'Website' });
  assert.match(tab.id, /^canvas:/);
  assert.equal(tab.pageId, null);
  assert.deepEqual(Object.keys(tab).sort(), ['id', 'kind', 'pageId', 'projectId', 'slug', 'threadId', 'title']);
});

test('reopening an existing project focuses its own durable tab without overwriting its selected page', () => {
  const existing = { ...canvas(), pinned: true, unpinnedIndex: 1 };
  const state: WorkspaceTabsState = { tabs: [chat, existing], activeId: chat.id };
  const reopened = openCanvasTab(state, { ...canvas(), id: 'canvas:new', title: 'Old disk title', pageId: null });
  assert.equal(reopened.activeId, existing.id);
  assert.equal(reopened.tabs, state.tabs);
  assert.equal(reopened.tabs[1], existing);
  assert.equal(openCanvasTab(reopened, canvas()), reopened);
});

test('same project id in another thread and distinct project ids remain distinct tabs', () => {
  let state: WorkspaceTabsState = { tabs: [], activeId: '' };
  for (const tab of [canvas(), canvas('project-2'), canvas('project-1', 'thread-2')]) state = openCanvasTab(state, tab);
  assert.equal(state.tabs.length, 3);
});

test('title/page changes round-trip v1 while unknown live state and paths are omitted', () => {
  const live = Object.assign(canvas(), { pendingUpdates: ['bytes'], diskPath: '/private/design', yjs: 'live' });
  const initial: WorkspaceTabsState = { tabs: [chat, live], activeId: live.id };
  const changed = updateCanvasTab(initial, live.id, { title: '  Landing  ', pageId: 'page-3' });
  const serialized = serializeWorkspaceTabs(changed);
  assert.equal(JSON.parse(serialized).version, 1);
  assert.ok(!serialized.includes('private') && !serialized.includes('pendingUpdates') && !serialized.includes('yjs'));
  const restored = deserializeWorkspaceTabs(serialized)!;
  assert.equal(restored.activeId, live.id);
  assert.deepEqual(restored.tabs[1], { ...canvas(), title: 'Landing', pageId: 'page-3' });
});

test('null selected page survives persistence and unchanged updates retain state identity', () => {
  const tab = { ...canvas(), pageId: null };
  const state: WorkspaceTabsState = { tabs: [tab], activeId: tab.id };
  assert.equal(updateCanvasTab(state, tab.id, {}), state);
  assert.equal(updateCanvasTab(state, tab.id, { title: ' ', pageId: null }), state);
  assert.equal((deserializeWorkspaceTabs(serializeWorkspaceTabs(state))!.tabs[0] as CanvasWorkspaceTab).pageId, null);
});

test.each(['id', 'title', 'projectId', 'slug', 'threadId'] as const)('invalid canvas %s is ignored without losing a valid neighbor', field => {
  for (const invalid of ['', ' ', 0, null, undefined]) {
    const restored = deserializeWorkspaceTabs(JSON.stringify({ version: 1, activeId: canvas().id,
      tabs: [chat, { ...canvas(), [field]: invalid }] }))!;
    assert.deepEqual(restored.tabs.map(tab => tab.id), [chat.id]);
    assert.equal(restored.activeId, chat.id);
  }
});

test.each([undefined, 10, {}, []])('invalid pageId %j is ignored without losing other tabs', pageId => {
  const restored = deserializeWorkspaceTabs(JSON.stringify({ version: 1, activeId: chat.id, tabs: [chat, { ...canvas(), pageId }] }))!;
  assert.deepEqual(restored.tabs.map(tab => tab.id), [chat.id]);
});

test('generic pruning protects native canvas owners while explicit close removes only the chosen tab', () => {
  const first = canvas(), second = canvas('project-2');
  const state: WorkspaceTabsState = { tabs: [first, chat, second], activeId: chat.id };
  expect(pruneWorkspaceTabs(state, 1)).toBe(state);
  const afterClose = closeTab(state, first.id);
  assert.deepEqual(afterClose.tabs.map(tab => tab.id), [chat.id, second.id]);
});

test('an unsaved canvas is marked as a draft, and a saved one carries no draft key at all', () => {
  const identity = { projectId: 'project-1', slug: 'website', threadId: 'thread-1', title: 'Website' };
  expect(newCanvasTab({ ...identity, draft: true }).draft).toBe(true);
  expect('draft' in newCanvasTab(identity)).toBe(false);
  expect('draft' in newCanvasTab({ ...identity, draft: false })).toBe(false);
});

test('saving retargets the same tab to its saved folder and drops the draft mark', () => {
  const draft: CanvasWorkspaceTab = { ...canvas(), slug: 'untitled-canvas', draft: true };
  const state: WorkspaceTabsState = { tabs: [chat, draft], activeId: draft.id };
  const saved = updateCanvasTab(state, draft.id, { slug: 'landing', draft: false });
  const tab = saved.tabs[1] as CanvasWorkspaceTab;
  expect(tab).toMatchObject({ id: draft.id, projectId: draft.projectId, slug: 'landing' });
  expect('draft' in tab).toBe(false);
  expect(updateCanvasTab(saved, draft.id, { slug: 'landing', draft: false })).toBe(saved);
});

test('only an exact draft flag survives persistence; anything else restores as a saved canvas', () => {
  const draft: CanvasWorkspaceTab = { ...canvas(), draft: true };
  const state: WorkspaceTabsState = { tabs: [draft], activeId: draft.id };
  const restored = deserializeWorkspaceTabs(serializeWorkspaceTabs(state))!.tabs[0] as CanvasWorkspaceTab;
  expect(restored.draft).toBe(true);
  const saved = deserializeWorkspaceTabs(serializeWorkspaceTabs({ tabs: [canvas()], activeId: canvas().id }))!.tabs[0] as CanvasWorkspaceTab;
  expect('draft' in saved).toBe(false);
  for (const value of ['true', 1, {}, false]) {
    const odd = deserializeWorkspaceTabs(JSON.stringify({ version: 1, activeId: draft.id, tabs: [{ ...draft, draft: value }] }))!.tabs[0] as CanvasWorkspaceTab;
    expect('draft' in odd).toBe(false);
  }
});

test('a video editor tab keeps its surface through persistence and a rename, and a canvas never gains one', () => {
  const video = newCanvasTab({ projectId: 'project-1', slug: 'promo', threadId: 'thread-1', title: 'Promo', surface: 'editor' });
  assert.equal(video.surface, 'editor');
  assert.equal(isEditorSurface(video), true);
  const renamed = updateCanvasTab({ tabs: [video], activeId: video.id }, video.id, { title: 'Launch', slug: 'launch' });
  const restored = deserializeWorkspaceTabs(serializeWorkspaceTabs(renamed))!.tabs[0] as CanvasWorkspaceTab;
  assert.deepEqual(restored, { ...video, title: 'Launch', slug: 'launch' });
  assert.equal(isEditorSurface(restored), true);

  const plain = newCanvasTab({ projectId: 'project-2', slug: 'site', threadId: 'thread-1', title: 'Site' });
  assert.equal(isEditorSurface(plain), false);
  assert.equal('surface' in (deserializeWorkspaceTabs(serializeWorkspaceTabs({ tabs: [plain], activeId: plain.id }))!.tabs[0] as object), false);
});

test('an unknown surface value is dropped on restore rather than guessed', () => {
  const raw = JSON.stringify({ version: 1, activeId: 'c', tabs: [{ id: 'c', kind: 'canvas', title: 'X', projectId: 'p', slug: 's', threadId: 't', pageId: null, surface: 'hologram' }] });
  assert.equal('surface' in (deserializeWorkspaceTabs(raw)!.tabs[0] as object), false);
});
