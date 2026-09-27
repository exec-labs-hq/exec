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

function Surface({ label, retain = false }: { label: string; retain?: boolean }): null {
  useBrowserSurface(label, 'https://example.com', retain);
  return null;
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
