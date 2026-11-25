import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { FilesPanelToggle } from '../TabStripToggles.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('the files panel toggle reflects the open state and calls onToggle', async () => {
  const onToggle = vi.fn();
  await act(async () => root.render(<FilesPanelToggle open onToggle={onToggle} />));
  const button = host.querySelector('button')!;
  expect(button.getAttribute('aria-label')).toBe('Toggle files panel');
  expect(button.getAttribute('aria-pressed')).toBe('true');
  await act(async () => button.click());
  expect(onToggle).toHaveBeenCalledTimes(1);
});
