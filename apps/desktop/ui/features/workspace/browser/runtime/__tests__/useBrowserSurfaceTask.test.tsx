import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { TASK_BROWSER_PAGE_CAP, isTaskCreationRetired, releaseTaskBrowserAdmissions, releaseTaskBrowserPages, retainedTaskBrowserLabels, retainedTaskBrowserPageCount, retiredTaskBrowserLabelCount } from '../taskPageRetention.js';
import { useBrowserSurface, type BrowserSurface } from '../useBrowserSurface.js';

const mocks = vi.hoisted(() => ({
  browserCreate: vi.fn<(label: string, url: string, rect: unknown, options?: { task?: boolean }) => Promise<void>>(),
  browserRelease: vi.fn<(label: string) => Promise<void>>(),
  browserSetVisible: vi.fn<(label: string, visible: boolean) => Promise<void>>(),
}));

vi.mock('../../../../../platform/tauri/browser.js', () => ({
  browserCreate: mocks.browserCreate,
  browserRelease: mocks.browserRelease,
  browserSetVisible: mocks.browserSetVisible,
  browserBack: vi.fn().mockResolvedValue(undefined),
  browserForward: vi.fn().mockResolvedValue(undefined),
  browserNavigate: vi.fn().mockResolvedValue(undefined),
  browserReload: vi.fn().mockResolvedValue(undefined),
  browserSetBounds: vi.fn().mockResolvedValue(undefined),
  browserSetFrozen: vi.fn().mockResolvedValue(undefined),
  browserSnapshot: vi.fn().mockResolvedValue(''),
  onBrowserCloseRetry: vi.fn().mockResolvedValue(() => {}),
  onBrowserState: vi.fn().mockResolvedValue(() => {}),
}));

let surface: BrowserSurface | null = null;

function Surface({ label, visible = true, task = true }: { label: string; visible?: boolean; task?: boolean }): React.JSX.Element {
  const current = useBrowserSurface(label, 'https://example.com', false, visible, task);
  surface = current;
  return <div ref={current.holeRef} />;
}

let host: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
  surface = null;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ left: 0, top: 0, right: 800, bottom: 600, x: 0, y: 0, width: 800, height: 600, toJSON: () => ({}) }),
  );
  mocks.browserCreate.mockResolvedValue(undefined);
  mocks.browserRelease.mockResolvedValue(undefined);
  mocks.browserSetVisible.mockResolvedValue(undefined);
  // The retention ledger is process wide: start each test with none retained.
  releaseTaskBrowserPages(retainedTaskBrowserLabels());
  await new Promise((resolve) => setTimeout(resolve, 5));
  mocks.browserRelease.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  await settle();
  host.remove();
  vi.restoreAllMocks();
});

test('hiding a Task page or switching resources keeps its native page and only hides it', async () => {
  await act(async () => root.render(<Surface label="browser-t1" />));
  await settle();
  await act(async () => root.render(<Surface label="browser-t1" visible={false} />));
  await settle();
  await act(async () => root.render(<></>));
  await settle();

  expect(mocks.browserRelease).not.toHaveBeenCalled();
  expect(mocks.browserSetVisible).toHaveBeenLastCalledWith('browser-t1', false);
});

test('coming back adopts the retained page and never creates one that closed', async () => {
  await act(async () => root.render(<Surface label="browser-t2" />));
  await settle();
  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-t2', 'https://example.com', expect.any(Object), { task: true });

  mocks.browserCreate.mockRejectedValueOnce(new Error('That browser tab is no longer open.'));
  await act(async () => root.render(<Surface label="browser-t2" visible={false} />));
  await settle();
  await act(async () => root.render(<Surface label="browser-t2" visible />));
  await settle();

  expect(surface!.unavailable).toBe(true);
  expect(surface!.opened).toBe(false);
  mocks.browserCreate.mockClear();
  await act(async () => surface!.navigate('https://elsewhere.test'));
  await act(async () => surface!.reload());
  await settle();
  expect(mocks.browserCreate).not.toHaveBeenCalled();
});

test('closing the Task releases its retained pages, and a project tab still releases on unmount', async () => {
  await act(async () => root.render(<><Surface label="browser-t3" /><Surface label="browser-p1" task={false} /></>));
  await settle();
  await act(async () => root.render(<></>));
  await settle();
  expect(mocks.browserRelease.mock.calls).toEqual([['browser-p1']]);

  releaseTaskBrowserPages(['browser-t3']);
  await settle();
  expect(mocks.browserRelease).toHaveBeenLastCalledWith('browser-t3');
});

test('retained Task pages are bounded: past the cap the oldest hidden page is released', async () => {
  const labels = Array.from({ length: TASK_BROWSER_PAGE_CAP + 1 }, (_, index) => `browser-cap-${index}`);
  for (const label of labels) {
    await act(async () => root.render(<Surface label={label} />));
    await settle();
  }
  await act(async () => root.render(<></>));
  await settle();

  expect(mocks.browserRelease).toHaveBeenCalledWith('browser-cap-0');
  expect(mocks.browserRelease).toHaveBeenCalledTimes(1);
});

function lastVisibility(label: string): boolean | null {
  const calls = mocks.browserSetVisible.mock.calls.filter(([called]) => called === label);
  return calls.length ? calls.at(-1)![1] : null;
}

test('releasing the Task while a page is still being created retires that creation and leaves no orphan', async () => {
  let finishCreate = (): void => {};
  mocks.browserCreate.mockImplementationOnce(() => new Promise<void>((resolve) => { finishCreate = resolve; }));
  await act(async () => root.render(<Surface label="browser-late1" />));
  const retained = retainedTaskBrowserPageCount();

  releaseTaskBrowserPages(['browser-late1']);
  await settle();
  expect(mocks.browserRelease.mock.calls).toEqual([['browser-late1']]);
  await act(async () => finishCreate());
  await settle();

  // The page native created after the release is released again, never shown or recorded.
  expect(mocks.browserRelease.mock.calls).toEqual([['browser-late1'], ['browser-late1']]);
  expect(lastVisibility('browser-late1')).not.toBe(true);
  expect(retainedTaskBrowserPageCount()).toBe(retained);
});

test('a stale creation never releases the page a newer mounted pane now owns', async () => {
  let finishStale = (): void => {};
  mocks.browserCreate.mockImplementationOnce(() => new Promise<void>((resolve) => { finishStale = resolve; }));
  await act(async () => root.render(<Surface key="old" label="browser-late2" />));
  releaseTaskBrowserPages(['browser-late2']);
  await settle();
  mocks.browserRelease.mockClear();

  await act(async () => root.render(<Surface key="new" label="browser-late2" />));
  await settle();
  expect(lastVisibility('browser-late2')).toBe(true);
  await act(async () => finishStale());
  await settle();

  expect(mocks.browserRelease).not.toHaveBeenCalled();
  expect(lastVisibility('browser-late2')).toBe(true);
  expect(retainedTaskBrowserPageCount()).toBeGreaterThan(0);
});

test('hide and switch still keep the page, and retirement history stays bounded', async () => {
  for (let index = 0; index < 300; index += 1) releaseTaskBrowserPages([`browser-gone-${index}`]);
  expect(retiredTaskBrowserLabelCount()).toBeLessThanOrEqual(128);
  await settle();
  mocks.browserRelease.mockClear();

  await act(async () => root.render(<Surface label="browser-keep" />));
  await settle();
  await act(async () => root.render(<Surface label="browser-keep" visible={false} />));
  await settle();
  expect(mocks.browserRelease).not.toHaveBeenCalled();
});

test('a host release queued before a new pane claims the same label never closes the new pane', async () => {
  await act(async () => root.render(<Surface key="old" label="browser-swap" />));
  await settle();
  mocks.browserRelease.mockClear();

  // The old Task host cleans up and a new pane claims the label in the same commit, before any task runs.
  await act(async () => {
    releaseTaskBrowserPages(['browser-swap']);
    root.render(<Surface key="new" label="browser-swap" />);
  });
  await settle();

  expect(mocks.browserRelease).not.toHaveBeenCalled();
  expect(lastVisibility('browser-swap')).toBe(true);
});

test('a host release still closes the page when its own pane is the owner or nobody is', async () => {
  await act(async () => root.render(<Surface label="browser-own" />));
  await settle();
  releaseTaskBrowserPages(['browser-own']); // pane still mounted: it is the captured owner
  await settle();
  expect(mocks.browserRelease).toHaveBeenCalledWith('browser-own');

  mocks.browserRelease.mockClear();
  await act(async () => root.render(<></>));
  await settle();
  releaseTaskBrowserPages(['browser-nobody']);
  await settle();
  expect(mocks.browserRelease).toHaveBeenCalledWith('browser-nobody');
});

test('a stale admission is released only when no pane has claimed it, and never retires a mounted claim', async () => {
  await act(async () => root.render(<Surface label="browser-mounted" />));
  await settle();
  mocks.browserRelease.mockClear();

  releaseTaskBrowserAdmissions(['browser-mounted']);
  await settle();
  expect(mocks.browserRelease).not.toHaveBeenCalled();
  expect(isTaskCreationRetired('browser-mounted', 0)).toBe(false);

  releaseTaskBrowserAdmissions(['browser-unclaimed']);
  expect(mocks.browserRelease.mock.calls).toEqual([['browser-unclaimed']]);
  expect(isTaskCreationRetired('browser-unclaimed', 0)).toBe(true);
});
