import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RailResizeHandle } from '../RailResizeHandle.js';

let rootEl: HTMLDivElement;
let aside: HTMLElement;
let reactRoot: Root;
let frames: FrameRequestCallback[] = [];

const flushFrames = (): void => {
  const pending = frames;
  frames = [];
  pending.forEach((cb) => cb(0));
};

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  rootEl = document.createElement('div');
  rootEl.id = 'root';
  rootEl.dataset.sidebar = 'on';
  rootEl.dataset.rightpanel = 'on';
  rootEl.style.setProperty('--rail-left-width', '280px');
  rootEl.style.setProperty('--rail-right-width', '300px');
  document.body.append(rootEl);
  aside = document.createElement('aside');
  rootEl.append(aside);
  reactRoot = createRoot(aside);
});

afterEach(async () => {
  await act(async () => reactRoot.unmount());
  rootEl.remove();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 0 });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('clamps aria-valuemax, aria-valuenow, and pointer drag commits to the real active viewport budget', async () => {
  // At 1000px with both rails on: room = 460, half = 230, right = 300 => left budget = max(230, 460 - clamp(220, 230, 300)) = 230
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
  vi.spyOn(aside, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 230, 900));
  const onResizeWidth = vi.fn();

  await act(async () => {
    reactRoot.render(
      <RailResizeHandle side="left" label="Resize sidebar" width={312} onResizeWidth={onResizeWidth} />,
    );
  });

  const handle = aside.querySelector<HTMLElement>('[role="separator"]')!;
  expect(handle.getAttribute('aria-valuemax')).toBe('230');
  expect(handle.getAttribute('aria-valuenow')).toBe('230');

  await act(async () => {
    handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 230 }));
  });
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 400 }));
  flushFrames();
  window.dispatchEvent(new MouseEvent('pointerup'));

  expect(onResizeWidth).toHaveBeenCalledWith(230);
});

test('outward keyboard arrow never overwrites a larger saved width downward when the rail is viewport-squeezed', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
  vi.spyOn(aside, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 230, 900));
  const onResizeWidth = vi.fn();

  await act(async () => {
    reactRoot.render(
      <RailResizeHandle side="left" label="Resize sidebar" width={312} onResizeWidth={onResizeWidth} />,
    );
  });

  const handle = aside.querySelector<HTMLElement>('[role="separator"]')!;
  await act(async () => {
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  });
  // Pressing outward while squeezed at 230 with saved width 312 must NOT overwrite 312 down to 230 or 238!
  expect(onResizeWidth).not.toHaveBeenCalled();

  // Pressing inward steps down from the clamped visible width (230 - 8 = 222)
  await act(async () => {
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  });
  expect(onResizeWidth).toHaveBeenCalledWith(222);
});

test('unmounting during an active pointer drag aborts listeners and cleans up #root[data-resizing] and cursor', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  vi.spyOn(aside, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 900));
  const onResizeWidth = vi.fn();

  await act(async () => {
    reactRoot.render(
      <RailResizeHandle side="left" label="Resize sidebar" width={280} onResizeWidth={onResizeWidth} />,
    );
  });

  const handle = aside.querySelector<HTMLElement>('[role="separator"]')!;
  await act(async () => {
    handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 280 }));
  });
  expect(rootEl.dataset.resizing).toBe('left');
  expect(document.body.style.cursor).toBe('col-resize');

  await act(async () => {
    reactRoot.unmount();
  });

  expect(rootEl.dataset.resizing).toBeUndefined();
  expect(document.body.style.cursor).toBe('');

  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 360 }));
  window.dispatchEvent(new MouseEvent('pointerup'));
  expect(onResizeWidth).not.toHaveBeenCalled();
});
