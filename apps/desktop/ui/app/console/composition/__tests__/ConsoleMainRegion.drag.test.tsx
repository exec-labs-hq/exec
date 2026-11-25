import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleMainRegion } from '../ConsoleMainRegion.js';

const windowCalls = vi.hoisted(() => ({
  startDragging: vi.fn().mockResolvedValue(undefined),
  toggleMaximize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/window.js', () => ({
  startWindowDragging: windowCalls.startDragging,
  toggleWindowMaximize: windowCalls.toggleMaximize,
}));
vi.mock('../../shell/SystemStatusBanners.js', () => ({ SystemStatusBanners: () => null }));
vi.mock('../ConsoleWorkspaceChromeRegion.js', () => ({ ConsoleWorkspaceChromeRegion: () => null }));
vi.mock('../ConsoleHomeRegion.js', () => ({ ConsoleHomeRegion: () => null }));
vi.mock('../ConsoleWorkspaceCanvasRegion.js', () => ({ ConsoleWorkspaceCanvasRegion: () => null }));
vi.mock('../ConsoleOverlayRegion.js', () => ({ ConsoleOverlayRegion: () => null }));
vi.mock('../ConsoleFeatureRoutes.js', () => ({
  ConsoleFeatureRoutes: () => (
    <div>
      <button type="button" aria-label="Primary action">Run</button>
    </div>
  ),
}));

let rootEl: HTMLDivElement;
let reactRoot: Root;

beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  windowCalls.startDragging.mockClear();
  windowCalls.toggleMaximize.mockClear();
  rootEl = document.createElement('div');
  rootEl.id = 'root';
  rootEl.dataset.titlebar = 'sidebar';
  document.body.append(rootEl);
  reactRoot = createRoot(rootEl);
  await act(async () => {
    reactRoot.render(
      <ConsoleMainRegion
        ports={{
          root: { storageHealth: 'healthy', health: {}, voice: { actions: { retry: vi.fn() } } },
        } as never}
      />,
    );
  });
});

afterEach(async () => {
  await act(async () => reactRoot.unmount());
  rootEl.remove();
});

test('main region drops conflicting min-w-[min(100%,540px)] utility and keeps min-w-0', () => {
  const main = rootEl.querySelector('main')!;
  expect(main.classList.contains('min-w-0')).toBe(true);
  expect(main.className).not.toContain('540px');
});

test('top-36px whitespace in sidebar titlebar mode drags and double-click zooms, while interactive controls and lower areas do not', () => {
  const main = rootEl.querySelector('main')!;
  const button = main.querySelector('button[aria-label="Primary action"]')!;

  main.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientY: 18, detail: 1 }));
  expect(windowCalls.startDragging).toHaveBeenCalledTimes(1);

  main.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0, clientY: 18 }));
  expect(windowCalls.toggleMaximize).toHaveBeenCalledTimes(1);

  windowCalls.startDragging.mockClear();
  windowCalls.toggleMaximize.mockClear();

  // Interactive button inside top 36px must NOT drag or maximize
  button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientY: 18, detail: 1 }));
  button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0, clientY: 18 }));
  expect(windowCalls.startDragging).not.toHaveBeenCalled();
  expect(windowCalls.toggleMaximize).not.toHaveBeenCalled();

  // Below 36px must NOT drag or maximize
  main.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientY: 36, detail: 1 }));
  main.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0, clientY: 48 }));
  expect(windowCalls.startDragging).not.toHaveBeenCalled();
  expect(windowCalls.toggleMaximize).not.toHaveBeenCalled();

  // Non-sidebar titlebar modes must NOT drag or maximize from main
  rootEl.dataset.titlebar = 'compact';
  main.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientY: 12, detail: 1 }));
  main.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0, clientY: 12 }));
  expect(windowCalls.startDragging).not.toHaveBeenCalled();
  expect(windowCalls.toggleMaximize).not.toHaveBeenCalled();
});
