import { act } from 'react';
import { expect, test } from 'vitest';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { at } from './support/at.js';
import {
  Harness, commands, deferred, native, onError, original, owner, pin, project, queueTabs, root, setInitial, setSplit, state,
} from './support/canvas-tab-commands-harness.js';

test('same-thread Open shares its exact promise and only places one tab after the list resolves', async () => {
  const list = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockReturnValue(list.promise);
  await act(async () => root.render(<Harness />));
  let first!: Promise<string | null>;
  await act(async () => {
    first = commands.openCanvasTab('one');
    expect(commands.openCanvasTab('one')).toBe(first);
    expect(native.list).toHaveBeenCalledOnce();
    expect(pin).not.toHaveBeenCalled();
  });
  await act(async () => list.resolve({ projects: [project('one')] }));
  expect(await first).toBe(state.tabs.find((tab) => tab.kind === 'canvas')?.id);
  expect(state.tabs.filter((tab) => tab.kind === 'canvas')).toHaveLength(1);
  expect(pin).toHaveBeenCalledOnce();
});

test('a restored Canvas-only layout receives one primary chat and retains every Canvas page', async () => {
  setInitial({ tabs: [{ ...original, pinned: true }], activeId: original.id });
  native.create.mockResolvedValue({ projectId: 'cp_new', slug: 'new', draft: true });
  await act(async () => root.render(<Harness />));
  await act(async () => commands.createCanvasTab());
  expect(state.tabs.find((tab) => tab.id === original.id)).toEqual({ ...original, pinned: true });
  const primary = state.tabs.filter((tab) => tab.kind === 'chat');
  expect(primary).toHaveLength(1);
  expect(state.activeId).toBe(at(primary, 0).id);
  const created = state.tabs.find((tab) => tab.kind === 'canvas' && tab.slug === 'new');
  expect(setSplit).toHaveBeenCalledWith({ tabId: created!.id, side: 'right', group: 'canvas' });
  expect(pin).toHaveBeenCalledWith(created!.id);
});

test('a canvas created from the New canvas menu is an unsaved draft, asked for and marked as one', async () => {
  setInitial({ tabs: [], activeId: '' });
  native.create.mockResolvedValue({ projectId: 'cp_new', slug: 'untitled-canvas', dirLabel: 'drafts/untitled-canvas', draft: true });
  await act(async () => root.render(<Harness />));
  await act(async () => commands.createCanvasTab());
  expect(native.create).toHaveBeenCalledWith({ thread_id: 'thread', title: 'Untitled canvas', draft: true });
  const created = state.tabs.find((tab) => tab.kind === 'canvas');
  expect(created).toMatchObject({ projectId: 'cp_new', slug: 'untitled-canvas', draft: true });
});

test('a video created from the New editor menu is an unsaved draft shown in the editor, in the canvas group', async () => {
  setInitial({ tabs: [], activeId: '' });
  native.create.mockResolvedValue({ projectId: 'cp_video', slug: 'untitled-video', dirLabel: 'drafts/editor/untitled-video', draft: true });
  await act(async () => root.render(<Harness />));
  await act(async () => commands.createEditorTab());
  expect(native.create).toHaveBeenCalledWith({ thread_id: 'thread', title: 'Untitled video', draft: true, editor: true });
  const created = state.tabs.find((tab) => tab.kind === 'canvas');
  expect(created).toMatchObject({ projectId: 'cp_video', slug: 'untitled-video', draft: true, surface: 'editor', title: 'Untitled video' });
  expect(setSplit).toHaveBeenCalledWith({ tabId: created!.id, side: 'right', group: 'canvas' });
  expect(pin).toHaveBeenCalledWith(created!.id);
});

test('opening the editor selects an attached managed chat while preserving the current detached chat', async () => {
  const detached = { ...createUntitledChat('thread'), detachedWindow: 'separate-chat' };
  const attached = createUntitledChat('thread');
  setInitial({ tabs: [detached, attached], activeId: detached.id });
  native.create.mockResolvedValue({ projectId: 'cp_video', slug: 'video', draft: true });
  await act(async () => root.render(<Harness />));
  await act(async () => commands.createEditorTab());
  expect(state.activeId).toBe(attached.id);
  expect(state.tabs).toContainEqual(detached);
  expect(state.tabs.filter(tab => tab.kind === 'chat')).toHaveLength(2);
});

test('a canvas created from the New canvas menu has no editor surface', async () => {
  setInitial({ tabs: [], activeId: '' });
  native.create.mockResolvedValue({ projectId: 'cp_c', slug: 'untitled-canvas', draft: true });
  await act(async () => root.render(<Harness />));
  await act(async () => commands.createCanvasTab());
  expect(state.tabs.find((tab) => tab.kind === 'canvas')).not.toHaveProperty('surface');
});

test('opening the native draft again reuses the existing Canvas tab', async () => {
  native.create.mockResolvedValue({ projectId: 'cp_new', slug: 'untitled-canvas', draft: true });
  native.list.mockResolvedValue({ projects: [{ ...project('untitled-canvas'), projectId: 'cp_new' }] });
  await act(async () => root.render(<Harness />));
  let created: string | null = null;
  await act(async () => { created = await commands.createCanvasTab(); });
  expect(state.tabs.find(tab => tab.id === created)).toMatchObject({ kind: 'canvas', draft: true });
  expect(setSplit).toHaveBeenCalledWith({ tabId: created, side: 'right', group: 'canvas' });
  await act(async () => { expect(await commands.openCanvasTab('untitled-canvas', 'cp_new', undefined, true)).toBe(created); });
  expect(state.tabs.filter(tab => tab.kind === 'canvas')).toHaveLength(1);
});

test('opening an existing project preserves durable title, page and pin instead of replacing its tab', async () => {
  setInitial({ tabs: [{ ...original, pinned: true }], activeId: original.id });
  native.list.mockResolvedValue({ projects: [project('existing')] });
  await act(async () => root.render(<Harness />));
  await act(async () => { expect(await commands.openCanvasTab('existing')).toBe(original.id); });
  expect(state.tabs.filter((tab) => tab.kind === 'canvas')).toEqual([{ ...original, pinned: true }]);
});

test('a saved Editor card reopens its exact project after the folder name changes', async () => {
  native.list.mockResolvedValue({ projects: [
    { ...project('old-title'), surface: 'editor' },
    { ...project('new-title'), projectId: 'cp_video', surface: 'editor' },
  ] });
  await act(async () => root.render(<Harness />));
  await act(async () => {
    expect(await commands.openCanvasTab('old-title', 'cp_video', undefined, false, 'editor')).not.toBeNull();
  });
  expect(state.tabs.find(tab => tab.kind === 'canvas')).toMatchObject({ slug: 'new-title', projectId: 'cp_video', surface: 'editor' });
});

test('twelve distinct create/Open requests hold their slots until each exact operation completes', async () => {
  const pending = Array.from({ length: 12 }, () => deferred<{ projects: ReturnType<typeof project>[] }>());
  let index = 0;
  native.list.mockImplementation(() => at(pending, index++).promise);
  native.create.mockResolvedValue({ projectId: 'cp_created', slug: 'created', draft: true });
  await act(async () => root.render(<Harness />));
  await act(async () => {
    for (let i = 0; i < 12; i++) void commands.openCanvasTab(`item-${i}`);
    expect(await commands.createCanvasTab()).toBeNull();
  });
  expect(native.list).toHaveBeenCalledTimes(12);
  expect(native.create).not.toHaveBeenCalled();
  expect(state.tabs).toEqual([]);
  await act(async () => at(pending, 0).resolve({ projects: [project('item-0')] }));
  await act(async () => { expect(await commands.createCanvasTab()).not.toBeNull(); });
  expect(native.create).toHaveBeenCalledOnce();
  await act(async () => pending.slice(1).forEach((entry) => entry.resolve({ projects: [] })));
});

test('a missing listed project remains unavailable and cannot create a client or tab', async () => {
  native.list.mockResolvedValue({ projects: [project('missing', true)] });
  await act(async () => root.render(<Harness />));
  await act(async () => { expect(await commands.openCanvasTab('missing')).toBeNull(); });
  expect(state.tabs).toEqual([]);
  expect(pin).not.toHaveBeenCalled();
  expect(native.create).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith('This canvas could not be found.');
});

test('an owner refusal is reported before create calls native or Open places a tab', async () => {
  const closing = 'This tab is still closing. Try again in a moment.';
  await act(async () => root.render(<Harness />));
  owner.refusal.mockReturnValueOnce(closing);
  await act(async () => { expect(await commands.createCanvasTab()).toBeNull(); });
  expect(native.create).not.toHaveBeenCalled();
  native.list.mockResolvedValue({ projects: [project('busy')] });
  owner.refusal.mockReturnValueOnce(closing);
  await act(async () => { expect(await commands.openCanvasTab('busy')).toBeNull(); });
  expect(onError).toHaveBeenNthCalledWith(1, closing);
  expect(onError).toHaveBeenNthCalledWith(2, closing);
  expect(owner.refusal).toHaveBeenLastCalledWith('cp_busy');
  expect(state.tabs).toEqual([]);
  expect(pin).not.toHaveBeenCalled();
  expect(setSplit).not.toHaveBeenCalled();
});

test('an Open selection refuses a same-slug replacement before placing or pinning a tab', async () => {
  native.list.mockResolvedValue({ projects: [project('one')] });
  await act(async () => root.render(<Harness />));
  const open: (slug: string, expectedProjectId?: string) => Promise<string | null> = commands.openCanvasTab;
  await act(async () => { expect(await open('one', 'cp_previous')).toBeNull(); });
  expect(state.tabs).toEqual([]);
  expect(pin).not.toHaveBeenCalled();
  expect(setSplit).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith('This canvas could not be found.');
});

test('Open shares only the same expected identity and exact picker guard', async () => {
  const lists = Array.from({ length: 3 }, () => deferred<{ projects: ReturnType<typeof project>[] }>());
  let index = 0;
  native.list.mockImplementation(() => at(lists, index++).promise);
  await act(async () => root.render(<Harness />));
  const guard = () => true;
  const first = commands.openCanvasTab('one', 'cp_one', guard);
  expect(commands.openCanvasTab('one', 'cp_one', guard)).toBe(first);
  const replaced = commands.openCanvasTab('one', 'cp_other', guard);
  const separate = commands.openCanvasTab('one', 'cp_one', () => true);
  expect(replaced).not.toBe(first);
  expect(separate).not.toBe(first);
  expect(native.list).toHaveBeenCalledTimes(3);
  await act(async () => lists.forEach(list => list.resolve({ projects: [project('one')] })));
  expect(await first).not.toBeNull();
  expect(await replaced).toBeNull();
  expect(await separate).toBe(await first);
});

test('opening a saved canvas preserves the original draft and places the saved tab on the right', async () => {
  const draft = { ...original, draft: true };
  setInitial({ tabs: [draft], activeId: draft.id });
  native.list.mockResolvedValue({ projects: [project('saved')] });
  await act(async () => root.render(<Harness />));
  let opened: string | null = null;
  await act(async () => { opened = await commands.openCanvasTab('saved', 'cp_saved'); });
  expect(state.tabs.find(tab => tab.id === draft.id)).toEqual(draft);
  expect(setSplit).toHaveBeenLastCalledWith({ tabId: opened, side: 'right', group: 'canvas' });
  expect(native.create).not.toHaveBeenCalled();
  expect(owner.closeTab).not.toHaveBeenCalled();
});

test('Open keeps its returned tab identity across a queued removal and preserves unrelated queued edits', async () => {
  const other = { ...original, id: 'other', projectId: 'cp_other', slug: 'other' };
  setInitial({ tabs: [original, other], activeId: original.id });
  native.list.mockResolvedValue({ projects: [project('existing')] });
  await act(async () => root.render(<Harness />));
  await act(async () => {
    queueTabs(state => ({ ...state, tabs: state.tabs.filter(tab => tab.id !== original.id)
      .map(tab => tab.id === other.id ? { ...tab, title: 'Queued edit' } : tab) }));
    expect(await commands.openCanvasTab('existing', 'cp_existing')).toBe(original.id);
  });
  expect(state.tabs.find(tab => tab.id === original.id)).toEqual(original);
  expect(state.tabs.find(tab => tab.id === other.id)?.title).toBe('Queued edit');
  expect(setSplit).toHaveBeenLastCalledWith({ tabId: original.id, side: 'right', group: 'canvas' });
});
