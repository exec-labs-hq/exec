import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useBrowserSurface } from '../useBrowserSurface.js';

const mocks = vi.hoisted(() => ({
  createDelays: [] as number[],
  browserCreate: vi.fn<(label: string, url: string, rect: unknown) => Promise<void>>(),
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

function Surface({ label, retain = false, visible }: { label: string; retain?: boolean; visible?: boolean }): React.JSX.Element {
  const surface = useBrowserSurface(label, 'https://example.com', retain, visible);
  return <div ref={surface.holeRef} />;
}

/** What the hole measures: jsdom has no layout, so tests set it and notify observers. */
const layout = { width: 800, height: 600 };
const observers = new Set<() => void>();
function resizeHole(width: number, height: number): void {
  layout.width = width;
  layout.height = height;
  for (const notify of observers) notify();
}

let host: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

/** The last visibility the page was given, or null if none. */
function lastVisibility(label: string): boolean | null {
  const calls = mocks.browserSetVisible.mock.calls.filter(([called]) => called === label);
  return calls.length ? calls.at(-1)![1] : null;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
  layout.width = 800;
  layout.height = 600;
  observers.clear();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ left: 10, top: 20, right: 10 + layout.width, bottom: 20 + layout.height, ...layout, x: 10, y: 20, toJSON: () => ({}) }),
  );
  vi.stubGlobal('ResizeObserver', class {
    private readonly notify: () => void;
    constructor(callback: () => void) { this.notify = callback; }
    observe(): void { observers.add(this.notify); }
    disconnect(): void { observers.delete(this.notify); }
    unobserve(): void {}
  });
  // Native creation resolves after React's cleanup, as it does over IPC, and
  // replies may arrive in either order: an earlier create can finish last.
  mocks.createDelays = [];
  mocks.browserCreate.mockImplementation(
    () => new Promise<void>((resolve) => setTimeout(resolve, mocks.createDelays.shift() ?? 5)),
  );
  mocks.browserRelease.mockResolvedValue(undefined);
  mocks.browserSetVisible.mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await settle();
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// React mounts, unmounts, and remounts in development; a quick switch back
// does the same in production. Both panes share one native page by label.
test('a page shown by a remounted pane is never released by the pane it replaced', async () => {
  await act(async () => root.render(<StrictMode><Surface label="browser-a" /></StrictMode>));
  await settle();

  expect(mocks.browserRelease).not.toHaveBeenCalled();
  expect(lastVisibility('browser-a')).toBe(true);
});

test("an agent's page shown by a remounted pane is never hidden by the pane it replaced", async () => {
  mocks.createDelays = [20, 5];
  await act(async () => root.render(<StrictMode><Surface label="browser-b" retain /></StrictMode>));
  await settle();

  expect(mocks.browserCreate).toHaveBeenCalledTimes(2);
  expect(lastVisibility('browser-b')).toBe(true);
});

test('leaving a page releases it once, and an agent page is only hidden', async () => {
  await act(async () => root.render(<><Surface label="browser-c" /><Surface label="browser-d" retain /></>));
  await settle();

  await act(async () => root.render(<></>));
  await settle();

  expect(mocks.browserRelease.mock.calls).toEqual([['browser-c']]);
  expect(lastVisibility('browser-d')).toBe(false);
});

test('a page created after its pane already left is released, not stranded', async () => {
  let finishCreate = (): void => {};
  mocks.browserCreate.mockImplementationOnce(() => new Promise<void>((resolve) => { finishCreate = resolve; }));
  await act(async () => root.render(<Surface label="browser-e" />));
  await act(async () => root.render(<></>));
  await settle();
  mocks.browserRelease.mockClear();

  await act(async () => finishCreate());
  await settle();

  expect(mocks.browserRelease).toHaveBeenCalledWith('browser-e');
  expect(lastVisibility('browser-e')).not.toBe(true);
});

test('a hidden panel never creates or shows a native page', async () => {
  await act(async () => root.render(<Surface label="browser-f" visible={false} />));
  await settle();

  expect(mocks.browserCreate).not.toHaveBeenCalled();
  expect(mocks.browserSetVisible).not.toHaveBeenCalledWith('browser-f', true);
});

test('a hole without usable bounds waits for real bounds instead of guessing a rectangle', async () => {
  layout.width = 0;
  layout.height = 0;
  await act(async () => root.render(<Surface label="browser-g" />));
  await settle();
  expect(mocks.browserCreate).not.toHaveBeenCalled();

  await act(async () => resizeHole(640, 480));
  await settle();

  expect(mocks.browserCreate).toHaveBeenCalledTimes(1);
  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-g', 'https://example.com', { x: 10, y: 20, width: 640, height: 480 });
  expect(lastVisibility('browser-g')).toBe(true);
});

test('hiding the panel lets the shown page go and showing it again restores it', async () => {
  await act(async () => root.render(<Surface label="browser-h" retain visible />));
  await settle();
  expect(lastVisibility('browser-h')).toBe(true);

  await act(async () => root.render(<Surface label="browser-h" retain visible={false} />));
  await settle();
  expect(lastVisibility('browser-h')).toBe(false);

  await act(async () => root.render(<Surface label="browser-h" retain visible />));
  await settle();
  expect(mocks.browserCreate).toHaveBeenCalledTimes(2);
  expect(lastVisibility('browser-h')).toBe(true);
});

test('switching tabs releases the old page and creates only the new one', async () => {
  await act(async () => root.render(<Surface key="a" label="browser-i" />));
  await settle();
  await act(async () => root.render(<Surface key="b" label="browser-j" />));
  await settle();

  expect(mocks.browserRelease.mock.calls).toEqual([['browser-i']]);
  expect(mocks.browserCreate.mock.calls.map(([label]) => label)).toEqual(['browser-i', 'browser-j']);
});

test('a page whose creation finishes after the panel hid is never shown', async () => {
  let finishCreate = (): void => {};
  mocks.browserCreate.mockImplementationOnce(() => new Promise<void>((resolve) => { finishCreate = resolve; }));
  await act(async () => root.render(<Surface label="browser-k" visible />));
  await act(async () => root.render(<Surface label="browser-k" visible={false} />));
  await settle();
  mocks.browserSetVisible.mockClear();
  mocks.browserRelease.mockClear();

  await act(async () => finishCreate());
  await settle();

  expect(mocks.browserSetVisible).not.toHaveBeenCalledWith('browser-k', true);
  expect(mocks.browserRelease).toHaveBeenCalledWith('browser-k');
});
