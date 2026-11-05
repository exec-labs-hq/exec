import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useMarkReadWhileOpen } from '../useMarkReadWhileOpen.js';

let root: Root;
let host: HTMLDivElement;
const markAllRead = vi.fn<() => Promise<boolean>>();

function Probe({ unread }: { unread: number }): null {
  useMarkReadWhileOpen(unread, markAllRead);
  return null;
}
const render = (unread: number) => act(async () => root.render(<Probe unread={unread} />));

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  markAllRead.mockResolvedValue(true);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('opening with unread rows marks them read, and so does a row that arrives later', async () => {
  await render(3);
  expect(markAllRead).toHaveBeenCalledTimes(1);
  await render(0);
  await render(1);
  expect(markAllRead).toHaveBeenCalledTimes(2);
});

test('nothing unread means no write', async () => {
  await render(0);
  expect(markAllRead).not.toHaveBeenCalled();
});

test('a failed write is not retried until the unread count changes', async () => {
  markAllRead.mockResolvedValue(false);
  await render(2);
  await render(0);
  await render(2);
  expect(markAllRead).toHaveBeenCalledTimes(1);
  await render(3);
  expect(markAllRead).toHaveBeenCalledTimes(2);
});
