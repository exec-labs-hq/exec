import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../../platform/tauri/app.js', () => ({
  getProcessResources: () => Promise.resolve(null),
  keepAwakeSupported: () => Promise.resolve(false),
  setKeepAwake: () => Promise.resolve(false),
}));

import { ResourceChip } from '../components/ResourceChip.js';

let root: Root;
let host: HTMLDivElement;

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

test('the chip is always on screen, reading 0 MB before any agent process exists', async () => {
  await act(async () => root.render(<ResourceChip />));
  expect(host.querySelector('button[aria-label="Agent resource usage, 0 MB memory"]')).not.toBeNull();
});
