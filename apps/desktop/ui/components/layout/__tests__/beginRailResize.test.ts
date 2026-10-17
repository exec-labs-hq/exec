import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { beginRailResize } from '../beginRailResize.js';

let root: HTMLElement;
let frames: FrameRequestCallback[] = [];
const flushFrame = (): void => { const run = frames; frames = []; run.forEach((callback) => callback(0)); };

beforeEach(() => {
  root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => {
  root.remove();
  vi.unstubAllGlobals();
});

test('drags through the css variable and commits to React once on release', () => {
  const onCommit = vi.fn();
  beginRailResize({ cssVar: '--sidebar-width', widthFor: (event) => event.clientX, onCommit });
  expect(root.dataset.resizing).toBe('true');

  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 300 }));
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 340 }));
  expect(root.style.getPropertyValue('--sidebar-width')).toBe('');
  flushFrame();
  expect(root.style.getPropertyValue('--sidebar-width')).toBe('340px');
  expect(onCommit).not.toHaveBeenCalled();

  window.dispatchEvent(new MouseEvent('pointerup'));
  expect(onCommit).toHaveBeenCalledExactlyOnceWith(340);
  expect(root.dataset.resizing).toBeUndefined();
});

test('a press without movement commits nothing and stops listening', () => {
  const onCommit = vi.fn();
  beginRailResize({ cssVar: '--right-width', widthFor: () => 1, onCommit });
  window.dispatchEvent(new MouseEvent('pointerup'));
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 5 }));
  expect(onCommit).not.toHaveBeenCalled();
  expect(root.style.getPropertyValue('--right-width')).toBe('');
});
