import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useBrowserFreeze, type BrowserFreeze } from '../useBrowserFreeze.js';

const mocks = vi.hoisted(() => ({
  browserSnapshot: vi.fn<(label: string) => Promise<string>>(),
  browserSetFrozen: vi.fn<(label: string, frozen: boolean) => Promise<void>>(),
}));

vi.mock('../../../../../platform/tauri/browser.js', () => mocks);

let host: HTMLDivElement;
let root: Root;
let freeze: BrowserFreeze;

function Probe(): React.JSX.Element {
  const pageRef = useRef<HTMLDivElement>(null);
  freeze = useBrowserFreeze('tab-1', pageRef);
  return <div ref={pageRef} data-page="" />;
}

/** Let effects, promise chains, and animation frames settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
  }
}

function openMenu(): HTMLElement {
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  menu.getBoundingClientRect = () => new DOMRect(150, 150, 200, 200);
  document.body.append(menu);
  return menu;
}

beforeEach(async () => {
  mocks.browserSnapshot.mockReset().mockResolvedValue('data:image/jpeg;base64,AAAA');
  mocks.browserSetFrozen.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
  const page = host.querySelector<HTMLElement>('[data-page]');
  if (page) page.getBoundingClientRect = () => new DOMRect(100, 100, 800, 600);
  await settle();
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

test('mount leaves page visibility to the surface', () => {
  expect(mocks.browserSnapshot).not.toHaveBeenCalled();
  expect(mocks.browserSetFrozen).not.toHaveBeenCalled();
});

test('a menu over the page swaps it for a snapshot, and closing restores the live page', async () => {
  const menu = openMenu();
  await settle();
  expect(mocks.browserSnapshot).toHaveBeenCalledWith('tab-1');
  expect(freeze.snapshot).toBe('data:image/jpeg;base64,AAAA');
  // The native page only steps aside once the image has painted.
  expect(mocks.browserSetFrozen).not.toHaveBeenCalled();
  act(() => freeze.onSnapshotShown());
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', true);

  menu.remove();
  await settle();
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', false);
  expect(freeze.snapshot).toBeNull();
});

test('a failed snapshot still moves the page aside so the menu stays usable', async () => {
  mocks.browserSnapshot.mockRejectedValue(new Error('capture failed'));
  const menu = openMenu();
  await settle();
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', true);
  menu.remove();
  await settle();
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', false);
});

test('closing the menu always restores the page, even before the freeze was recorded', async () => {
  let resolveSnapshot: (image: string) => void = () => {};
  mocks.browserSnapshot.mockReturnValue(new Promise((resolve) => { resolveSnapshot = resolve; }));
  const menu = openMenu();
  await settle();
  menu.remove();
  await settle();
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', false);

  // A snapshot that lands after the menu closed must not hide the page again.
  resolveSnapshot('data:image/jpeg;base64,LATE');
  await settle();
  act(() => freeze.onSnapshotShown());
  expect(mocks.browserSetFrozen).not.toHaveBeenCalledWith('tab-1', true);
  expect(freeze.snapshot).toBeNull();
});
