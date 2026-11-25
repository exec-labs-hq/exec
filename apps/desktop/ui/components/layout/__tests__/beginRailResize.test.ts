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

test.each([
  ['left', 'right'],
  ['right', 'left'],
] as const)('drags the %s rail only and commits to React once on release', (side, other) => {
  const onCommit = vi.fn();
  const property = `--rail-${side}-width`;
  const otherProperty = `--rail-${other}-width`;
  root.style.setProperty(otherProperty, '260px');
  beginRailResize({ side, widthFor: (event) => event.clientX, onCommit });
  expect(root.dataset.resizing).toBe(side);

  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 300 }));
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 340 }));
  expect(root.style.getPropertyValue(property)).toBe('');
  flushFrame();
  expect(root.style.getPropertyValue(property)).toBe('340px');
  expect(root.style.getPropertyValue(otherProperty)).toBe('260px');
  expect(onCommit).not.toHaveBeenCalled();

  window.dispatchEvent(new MouseEvent('pointerup'));
  expect(onCommit).toHaveBeenCalledExactlyOnceWith(340);
  expect(root.style.getPropertyValue(otherProperty)).toBe('260px');
  expect(root.dataset.resizing).toBeUndefined();
});

test('a press without movement commits nothing and stops listening', () => {
  const onCommit = vi.fn();
  beginRailResize({ side: 'left', widthFor: () => 1, onCommit });
  window.dispatchEvent(new MouseEvent('pointerup'));
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 5 }));
  expect(onCommit).not.toHaveBeenCalled();
  expect(root.style.getPropertyValue('--rail-left-width')).toBe('');
});

test('a second pointer drag cannot start before blur releases the first', () => {
  const first = vi.fn();
  const second = vi.fn();
  beginRailResize({ side: 'left', widthFor: () => 320, onCommit: first });
  beginRailResize({ side: 'right', widthFor: () => 220, onCommit: second });
  window.dispatchEvent(new MouseEvent('pointermove', { clientX: 320 }));
  window.dispatchEvent(new Event('blur'));
  expect(first).toHaveBeenCalledExactlyOnceWith(320);
  expect(second).not.toHaveBeenCalled();
  expect(root.dataset.resizing).toBeUndefined();
});
