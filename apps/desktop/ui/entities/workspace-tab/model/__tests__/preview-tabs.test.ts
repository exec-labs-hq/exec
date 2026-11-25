import { expect, test } from 'vitest';
import { newCanvasTab, updateCanvasTab } from '../canvas-tabs.js';
import { findPreviewTab, newPreviewTab, openPreviewTab } from '../preview-tabs.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import type { WorkspaceTabsState } from '../state.js';

const canvas = newCanvasTab({ projectId: 'cp_1', slug: 'cut', threadId: 'th_1', title: 'Launch', draft: true });
const base: WorkspaceTabsState = { tabs: [canvas], activeId: canvas.id };

test('a preview names the canvas it plays and opens beside it, activated', () => {
  const preview = newPreviewTab(canvas);
  expect(preview).toMatchObject({ kind: 'preview', projectId: 'cp_1', slug: 'cut', threadId: 'th_1', title: 'Launch preview', draft: true });
  const opened = openPreviewTab(base, preview);
  expect(opened.tabs.map((tab) => tab.kind)).toEqual(['canvas', 'preview']);
  expect(opened.activeId).toBe(preview.id);
});

test('asking again shows the preview that is open instead of stacking another', () => {
  const first = openPreviewTab(base, newPreviewTab(canvas));
  const again = openPreviewTab({ ...first, activeId: canvas.id }, newPreviewTab(canvas));
  expect(again.tabs).toHaveLength(2);
  expect(again.activeId).toBe(findPreviewTab(again, 'th_1', 'cp_1')!.id);
  const other = openPreviewTab(first, newPreviewTab({ ...canvas, projectId: 'cp_2' }));
  expect(other.tabs.filter((tab) => tab.kind === 'preview')).toHaveLength(2);
});

test('a preview is never restored: it is rebuilt from the canvas that opens it', () => {
  const state = openPreviewTab(base, newPreviewTab(canvas));
  const restored = deserializeWorkspaceTabs(serializeWorkspaceTabs(state));
  expect(restored?.tabs.map((tab) => tab.kind)).toEqual(['canvas']);
});

test('saving or renaming the canvas moves its preview with it, and only that canvas\'s preview', () => {
  const mine = newPreviewTab(canvas);
  const theirs = newPreviewTab({ ...canvas, projectId: 'cp_2', slug: 'other', title: 'Other' });
  const state = { tabs: [canvas, mine, theirs], activeId: canvas.id };
  const saved = updateCanvasTab(state, canvas.id, { slug: 'launch', title: 'Launch v2', draft: false });
  const after = saved.tabs.find((tab) => tab.id === mine.id);
  expect(after).toMatchObject({ slug: 'launch', title: 'Launch v2 preview' });
  expect(after && 'draft' in after).toBe(false);
  expect(saved.tabs.find((tab) => tab.id === theirs.id)).toBe(theirs);
  // Nothing changed, nothing rebuilt.
  expect(updateCanvasTab(saved, canvas.id, {})).toBe(saved);
});
