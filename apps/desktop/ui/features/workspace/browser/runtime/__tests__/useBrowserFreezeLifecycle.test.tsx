import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ErrorNotice } from '../../../../../components/ErrorNotice.js';
import { useBrowserFreeze, type BrowserFreeze } from '../useBrowserFreeze.js';

const mocks = vi.hoisted(() => ({
  browserSnapshot: vi.fn<(label: string) => Promise<string>>(),
  browserSetFrozen: vi.fn<(label: string, frozen: boolean) => Promise<void>>(),
}));

vi.mock('../../../../../platform/tauri/browser.js', () => mocks);

let host: HTMLDivElement;
let root: Root;
let freeze: BrowserFreeze;

function Probe({ opened = true }: { opened?: boolean }): React.JSX.Element {
  const pageRef = useRef<HTMLDivElement>(null);
  freeze = useBrowserFreeze('tab-1', pageRef, opened);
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
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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

test('an error notice open while the start page navigates freezes the newly opened page', async () => {
  await act(async () => root.render(<Probe opened={false} />));
  const page = host.querySelector<HTMLElement>('[data-page]');
  if (page) page.getBoundingClientRect = () => new DOMRect(100, 100, 800, 600);
  await settle();

  const notice = document.createElement('div');
  notice.setAttribute('data-error-notice', '');
  notice.getBoundingClientRect = () => new DOMRect(120, 48, 520, 88);
  document.body.append(notice);
  await settle();
  expect(mocks.browserSnapshot).not.toHaveBeenCalled();
  expect(mocks.browserSetFrozen).not.toHaveBeenCalled();

  await act(async () => root.render(<Probe opened />));
  await settle();
  expect(mocks.browserSnapshot).toHaveBeenCalledWith('tab-1');
  act(() => freeze.onSnapshotShown());
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', true);
});

test('a floating ErrorNotice over an open browser page freezes it until dismissed', async () => {
  await act(async () => root.render(
    <>
      <Probe opened />
      <ErrorNotice
        title="Couldn't complete that action"
        description="Artifact could not be opened. Try again."
      />
    </>,
  ));
  const page = host.querySelector<HTMLElement>('[data-page]');
  if (page) page.getBoundingClientRect = () => new DOMRect(275, 84, 725, 680);
  const notice = document.body.querySelector<HTMLElement>('[role="alert"]');
  if (notice) notice.getBoundingClientRect = () => new DOMRect(620, 560, 360, 88);
  await settle();

  expect(mocks.browserSnapshot).toHaveBeenCalledWith('tab-1');
  expect(freeze.snapshot).toBe('data:image/jpeg;base64,AAAA');
  act(() => freeze.onSnapshotShown());
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', true);

  await act(async () => root.render(<Probe opened />));
  await settle();
  expect(mocks.browserSetFrozen).toHaveBeenLastCalledWith('tab-1', false);
  expect(freeze.snapshot).toBeNull();
});
