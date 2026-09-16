import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { LoopsNotice } from '../LoopsNotice.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('an empty notice is absent and a visible notice dismisses through its owner callback', async () => {
  const onDismiss = vi.fn();
  await act(async () => root.render(<LoopsNotice text={null} onDismiss={onDismiss} />));
  expect(host.textContent).toBe('');

  await act(async () => root.render(<LoopsNotice text="Loop updated" onDismiss={onDismiss} />));
  expect(host.textContent).toContain('Loop updated');
  await act(async () => host.querySelector('button')?.click());
  expect(onDismiss).toHaveBeenCalledOnce();
});
