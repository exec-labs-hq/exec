import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CanvasPaneStatus } from '../components/chrome/CanvasPaneStatus.js';
import { CanvasOpenPicker } from '../components/chrome/CanvasOpenPicker.js';
import type { CanvasOpenPickerProps } from '../model/open-picker.js';
import type { StudioSession } from '../runtime/project-session.js';
import { createChromeFixture, fakeSession, renderLive, setValue, tab, workspace, type ChromeFixture } from './support/chrome-fixture.js';

const native = vi.hoisted(() => ({ list: vi.fn(), discard: vi.fn() }));
vi.mock('../../../platform/tauri/studio/projects.js', () => ({ studioProjectList: native.list, studioProjectDiscardDraft: native.discard }));

let fixture: ChromeFixture;
let live: { session: StudioSession | null };
let current: boolean;
let openCanvas: ReturnType<typeof vi.fn<CanvasOpenPickerProps['openCanvas']>>;
let dismiss: ReturnType<typeof vi.fn<CanvasOpenPickerProps['onDismiss']>>;
const project = (slug: string, missing = false) => ({
  slug, projectId: `cp_${slug}`, title: `Canvas ${slug}`, missing, pages: [], updatedAt: null,
});
/** Saved canvases are `rows`; the drafts call answers `drafts`. */
const listed = (rows: ReturnType<typeof project>[], drafts: ReturnType<typeof project>[] = []) =>
  async (args: { draft?: boolean }) => ({ projects: args.draft ? drafts : rows });
/** The saved list stays pending on `promise`; the drafts list is already empty. */
const pending = (promise: Promise<unknown>) => (args: { draft?: boolean }) =>
  args.draft ? Promise.resolve({ projects: [] }) : promise;
const savedLists = () => native.list.mock.calls.filter(([args]) => !args.draft);
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const button = (text: string) => [...document.body.querySelectorAll<HTMLButtonElement>('button')]
  .find(item => item.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
async function picker() {
  await act(async () => fixture.root.render(<CanvasOpenPicker tab={tab} openCanvas={openCanvas}
    isCurrent={() => current} onDismiss={dismiss} />));
}
async function card() {
  const Provider = workspace(live);
  await renderLive(fixture, <Provider><CanvasPaneStatus tab={{ ...tab, draft: true }} view={fixture.view}
    onOpenCanvas={openCanvas} /></Provider>);
}
beforeEach(() => {
  native.list.mockReset();
  native.discard.mockReset();
  fixture = createChromeFixture();
  current = true;
  live = { session: { ...fakeSession().session, isCurrent: () => current } as StudioSession };
  openCanvas = vi.fn(async () => 'saved-tab');
  dismiss = vi.fn();
});
afterEach(async () => fixture.dispose());

test('the empty draft card opens the current project picker only when clicked', async () => {
  native.list.mockImplementation(listed([project('one')]));
  await card();
  expect(native.list).not.toHaveBeenCalled();
  await click('Open Canvas');
  expect(native.list).toHaveBeenCalledWith({ thread_id: tab.threadId });
  expect(native.list).toHaveBeenCalledWith({ thread_id: tab.threadId, draft: true });
  expect(document.body.textContent).toContain('Saved canvases in this project');
  const dialog = document.querySelector('dialog')!;
  expect(dialog).not.toBeNull();
  expect(dialog.closest('.pointer-events-auto,.pointer-events-none')?.classList.contains('pointer-events-auto')).toBe(true);
  expect(openCanvas).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
  expect(document.body.textContent).not.toContain('Saved canvases in this project');
  expect(fixture.container.textContent).toContain('Start creating');
});

test('an expired card session cannot start listing or opening', async () => {
  await card();
  current = false;
  await click('Open Canvas');
  expect(native.list).not.toHaveBeenCalled();
  expect(openCanvas).not.toHaveBeenCalled();
});

test('loading has no selectable rows, and an empty list gives fixed project-scoped copy', async () => {
  const list = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockImplementation(pending(list.promise));
  await picker();
  expect(document.body.textContent).toContain('Loading canvases');
  expect(document.querySelector('[aria-label="Saved canvases"]')).toBeNull();
  await act(async () => list.resolve({ projects: [] }));
  expect(document.body.textContent).toContain('No saved canvases');
  expect(openCanvas).not.toHaveBeenCalled();
});

test('a failed list hides the raw cause and retries once only after an explicit Retry', async () => {
  let savedCalls = 0;
  native.list.mockImplementation(async (args: { draft?: boolean }) => {
    if (args.draft) return { projects: [] };
    if (savedCalls++ === 0) throw new Error('/private/account/secret');
    return { projects: [project('one')] };
  });
  await picker();
  expect(document.body.textContent).toContain('Canvases could not be loaded. Try again.');
  expect(document.body.textContent).not.toContain('/private/account/secret');
  expect(savedLists()).toHaveLength(1);
  await click('Try again');
  expect(savedLists()).toHaveLength(2);
  expect(button('Canvas one')).toBeDefined();
});

test('unavailable projects cannot open, while a live row forwards exact identity and lifetime', async () => {
  native.list.mockImplementation(listed([project('missing', true), project('one')]));
  await picker();
  const unavailable = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Canvas missingUnavailable')!;
  expect(unavailable.disabled).toBe(true);
  await act(async () => unavailable.click());
  expect(openCanvas).not.toHaveBeenCalled();
  await click('Canvas one');
  expect(openCanvas).toHaveBeenCalledExactlyOnceWith('one', 'cp_one', expect.any(Function), false);
  const guard = openCanvas.mock.calls[0]![2]!;
  expect(guard()).toBe(true);
  expect(dismiss).toHaveBeenCalledOnce();
  await act(async () => fixture.root.render(null));
  expect(guard()).toBe(false);
});

test('a listed canvas without an available identity has a disabled row', async () => {
  native.list.mockImplementation(listed([{ ...project('unidentified'), projectId: '' }]));
  await picker();
  const row = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.startsWith('Canvas unidentified'))!;
  expect(row.disabled).toBe(true);
  expect(row.textContent).toContain('Unavailable');
  expect(openCanvas).not.toHaveBeenCalled();
});

test('search is bounded to 256 characters and filters titles without changing native discovery', async () => {
  native.list.mockImplementation(listed([project('one'), project('two')]));
  await picker();
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search canvases"]')!;
  await setValue(input, 'TWO');
  expect(button('Canvas two')).toBeDefined();
  expect(button('Canvas one')).toBeUndefined();
  await setValue(input, 'x'.repeat(300));
  expect(input.value).toHaveLength(256);
  expect(document.body.textContent).toContain('No matching canvases.');
  expect(savedLists()).toHaveLength(1);
});

test.each(['null', 'throw'] as const)('an Open %s leaves the picker available with fixed Retry copy', async (result) => {
  native.list.mockImplementation(listed([project('one')]));
  if (result === 'null') openCanvas.mockResolvedValueOnce(null);
  else openCanvas.mockRejectedValueOnce(new Error('/private/open/secret'));
  await picker();
  await click('Canvas one');
  expect(dismiss).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('This canvas could not be opened. Try again.');
  expect(document.body.textContent).not.toContain('/private/open/secret');
  await click('Try again');
  await click('Canvas one');
  expect(openCanvas).toHaveBeenCalledTimes(2);
  expect(openCanvas.mock.calls[1]![2]).toBe(openCanvas.mock.calls[0]![2]);
  expect(dismiss).toHaveBeenCalledOnce();
});

test('repeated selection while Open is pending starts only one finite command', async () => {
  const opened = deferred<string | null>();
  native.list.mockImplementation(listed([project('one')]));
  openCanvas.mockReturnValue(opened.promise);
  await picker();
  const row = button('Canvas one');
  await act(async () => { row.click(); row.click(); });
  expect(openCanvas).toHaveBeenCalledOnce();
  expect(row.disabled).toBe(true);
  await act(async () => opened.resolve('saved-tab'));
  expect(dismiss).toHaveBeenCalledOnce();
});

test.each(['session', 'replacement', 'unmount'] as const)('a late list after %s cannot publish actionable rows', async (retirement) => {
  const list = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockImplementation(pending(list.promise));
  await card();
  await click('Open Canvas');
  if (retirement === 'session') current = false;
  else if (retirement === 'replacement') live.session = { ...fakeSession().session, isCurrent: () => true } as StudioSession;
  else await act(async () => fixture.root.render(null));
  await act(async () => list.resolve({ projects: [project('one')] }));
  expect(button('Canvas one')).toBeUndefined();
  expect(openCanvas).not.toHaveBeenCalled();
});

test('an unmounted picker invalidates its stable Open guard and mutes late failure', async () => {
  const opened = deferred<string | null>();
  native.list.mockImplementation(listed([project('one')]));
  openCanvas.mockReturnValue(opened.promise);
  await picker();
  await click('Canvas one');
  const guard = openCanvas.mock.calls[0]![2]!;
  expect(guard()).toBe(true);
  await act(async () => fixture.root.render(null));
  expect(guard()).toBe(false);
  await act(async () => opened.reject(new Error('private failure')));
  expect(dismiss).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain('This canvas could not be opened.');
});

test('changing the picker thread cannot publish an old list into the new project', async () => {
  const list = deferred<{ projects: ReturnType<typeof project>[] }>();
  native.list.mockImplementation(pending(list.promise));
  await picker();
  await act(async () => fixture.root.render(<CanvasOpenPicker tab={{ ...tab, threadId: 'other-thread' }}
    openCanvas={openCanvas} isCurrent={() => current} onDismiss={dismiss} />));
  await act(async () => list.resolve({ projects: [project('one')] }));
  expect(button('Canvas one')).toBeUndefined();
  expect(savedLists()).toHaveLength(1);
  expect(openCanvas).not.toHaveBeenCalled();
});

const openDrafts = () => [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(item => item.getAttribute('aria-label')?.startsWith('Drafts'))!.click();
const radio = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(item => item.getAttribute('aria-label') === label)!;

test('Saved is listed first and open by default, Drafts next', async () => {
  native.list.mockImplementation(listed([project('saved')], [project('draft')]));
  await picker();
  const radios = [...document.querySelectorAll('[role="radio"]')].map(item => item.getAttribute('aria-label'));
  expect(radios).toEqual(['Saved (1)', 'Drafts (1)']);
  expect(radio('Saved (1)').getAttribute('aria-checked')).toBe('true');
  expect(button('Canvas saved')).toBeDefined();
  expect(button('Canvas draft')).toBeUndefined();
  await act(async () => radio('Drafts (1)').click());
  expect(button('Canvas draft')).toBeDefined();
  expect(button('Canvas saved')).toBeUndefined();
});

test('an empty Drafts list says so inside the same fixed-size picker', async () => {
  native.list.mockImplementation(listed([project('saved')]));
  await picker();
  await act(async () => radio('Drafts (0)').click());
  expect(document.body.textContent).toContain('No drafts');
  expect(document.querySelector('.h-\\[360px\\]')).not.toBeNull();
});

test('with no drafts the picker opens on Saved', async () => {
  native.list.mockImplementation(listed([project('saved')]));
  await picker();
  expect(radio('Saved (1)').getAttribute('aria-checked')).toBe('true');
  expect(document.body.textContent).toContain('Saved canvases in this project');
});

test('a failed drafts list does not hide the saved canvases', async () => {
  native.list.mockImplementation(async (args: { draft?: boolean }) => {
    if (args.draft) throw new Error('no drafts folder');
    return { projects: [project('saved')] };
  });
  await picker();
  expect(button('Canvas saved')).toBeDefined();
});

test('opening from the Drafts list asks for a draft tab, and from Saved for a saved one', async () => {
  native.list.mockImplementation(listed([project('saved')], [project('draft')]));
  await picker();
  await act(async () => radio('Drafts (1)').click());
  await click('Canvas draft');
  expect(openCanvas).toHaveBeenLastCalledWith('draft', 'cp_draft', expect.any(Function), true);
  await act(async () => radio('Saved (1)').click());
  await click('Canvas saved');
  expect(openCanvas).toHaveBeenLastCalledWith('saved', 'cp_saved', expect.any(Function), false);
});

test('deleting a draft needs a confirmation, then removes only that draft', async () => {
  native.list.mockImplementation(listed([], [project('one'), project('two')]));
  native.discard.mockResolvedValue({});
  await picker();
  await act(async () => openDrafts());
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Delete draft Canvas one"]')!.click());
  expect(native.discard).not.toHaveBeenCalled();
  await click('Cancel');
  expect(button('Canvas one')).toBeDefined();
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Delete draft Canvas one"]')!.click());
  await click('Delete');
  expect(native.discard).toHaveBeenCalledExactlyOnceWith({ thread_id: tab.threadId, project_id: 'cp_one', slug: 'one' });
  expect(button('Canvas one')).toBeUndefined();
  expect(button('Canvas two')).toBeDefined();
});

test('a draft that could not be deleted stays listed with a fixed message', async () => {
  native.list.mockImplementation(listed([], [project('one')]));
  native.discard.mockRejectedValue(new Error('/private/secret'));
  await picker();
  await act(async () => openDrafts());
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Delete draft Canvas one"]')!.click());
  await click('Delete');
  expect(document.querySelector('[role="group"]')).not.toBeNull();
  expect(document.body.textContent).toContain('This draft could not be deleted. Try again.');
  expect(document.body.textContent).not.toContain('/private/secret');
});

test('saved canvases can never be deleted from the picker', async () => {
  native.list.mockImplementation(listed([project('saved')]));
  await picker();
  expect(document.querySelector('[aria-label^="Delete draft"]')).toBeNull();
});
