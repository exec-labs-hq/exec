import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest';
import { CanvasOpenPicker } from '../components/chrome/CanvasOpenPicker.js';
import type { CanvasOpenPickerProps } from '../model/open-picker.js';
import { createChromeFixture, tab, type ChromeFixture } from './support/chrome-fixture.js';

const native = vi.hoisted(() => ({ list: vi.fn(), discard: vi.fn() }));
vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectList: native.list,
  studioProjectDiscardDraft: native.discard,
}));

let fixture: ChromeFixture;
let current: boolean;
let openCanvas: Mock<CanvasOpenPickerProps['openCanvas']>;
let dismiss: Mock<CanvasOpenPickerProps['onDismiss']>;

const canvasProject = (slug: string) => ({
  slug, projectId: `cp_${slug}`, title: `Canvas ${slug}`, missing: false, pages: [], updatedAt: null,
});
const videoProject = (slug: string) => ({
  ...canvasProject(slug), title: `Video ${slug}`, surface: 'editor' as const,
});
const button = (text: string) => [...document.body.querySelectorAll<HTMLButtonElement>('button')]
  .find(item => item.textContent === text);
const radio = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
  .find(item => item.getAttribute('aria-label') === label)!;
const click = (text: string) => act(async () => button(text)!.click());
const renderEditorPicker = (readOnly = false) =>
  act(async () => fixture.root.render(
    <CanvasOpenPicker tab={{ ...tab, surface: 'editor', ...(readOnly ? { readOnly: true } : {}) }}
      openCanvas={openCanvas} isCurrent={() => current} onDismiss={dismiss} />,
  ));

beforeEach(() => {
  native.list.mockReset();
  native.discard.mockReset();
  fixture = createChromeFixture();
  current = true;
  openCanvas = vi.fn(async () => 'editor-tab');
  dismiss = vi.fn();
});
afterEach(async () => fixture.dispose());

test('Editor picker lists saved Project Editors by default and reopens them in Editor', async () => {
  native.list.mockImplementation(async (args: { draft?: boolean }) => ({
    projects: args.draft
      ? [canvasProject('draft-canvas'), { ...videoProject('current'), projectId: tab.projectId }, videoProject('rough-cut')]
      : [canvasProject('saved-canvas'), videoProject('final-cut')],
  }));
  await renderEditorPicker();
  expect(native.list).toHaveBeenCalledWith({ thread_id: tab.threadId });
  expect(native.list).toHaveBeenCalledWith({ thread_id: tab.threadId, draft: true });
  expect(document.querySelector('dialog')?.getAttribute('aria-label')).toBe('Open video');
  expect(radio('Saved (1)').getAttribute('aria-checked')).toBe('true');
  expect(radio('Drafts (1)')).toBeDefined();
  expect(button('Canvas saved-canvas')).toBeUndefined();
  expect(button('Video final-cut')).toBeDefined();
  await click('Video final-cut');
  expect(openCanvas).toHaveBeenCalledExactlyOnceWith('final-cut', 'cp_final-cut', expect.any(Function), false, 'editor');
  expect(dismiss).toHaveBeenCalledOnce();
});

test('Editor Drafts tab excludes the current video draft, opens other drafts in Editor, and confirms draft deletion', async () => {
  native.list.mockImplementation(async (args: { draft?: boolean }) => ({
    projects: args.draft
      ? [canvasProject('draft-canvas'), { ...videoProject('current'), projectId: tab.projectId }, videoProject('cut-one'), videoProject('cut-two')]
      : [videoProject('saved-cut')],
  }));
  native.discard.mockResolvedValue({});
  await renderEditorPicker();
  await act(async () => radio('Drafts (2)').click());
  expect(button('Canvas draft-canvas')).toBeUndefined();
  expect(button('Video current')).toBeUndefined();
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Delete draft Video cut-one"]')!.click());
  expect(native.discard).not.toHaveBeenCalled();
  await click('Delete');
  expect(native.discard).toHaveBeenCalledExactlyOnceWith({ thread_id: tab.threadId, project_id: 'cp_cut-one', slug: 'cut-one' });
  expect(button('Video cut-one')).toBeUndefined();
  await click('Video cut-two');
  expect(openCanvas).toHaveBeenCalledExactlyOnceWith('cut-two', 'cp_cut-two', expect.any(Function), true, 'editor');
});
