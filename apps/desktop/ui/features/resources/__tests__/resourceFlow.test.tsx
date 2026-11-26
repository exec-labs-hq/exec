import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const MB = 1024 ** 2;
const sample = (mb: number, count: number) => ({ rssBytes: mb * MB, cpuPercent: 1, processCount: count, top: [] });
const native = vi.hoisted(() => ({ calls: 0, next: (): unknown => null, pending: false }));

vi.mock('../../../platform/tauri/app.js', () => ({
  getProcessResources: () => {
    native.calls += 1;
    return native.pending ? new Promise(() => undefined) : Promise.resolve(native.next());
  },
}));

import { ResourceSummary } from '../components/ResourceSummary.js';

let root: Root;
let host: HTMLDivElement;
let visibility = 'visible';
const label = () => host.querySelector('[role="menuitem"][aria-label^="Agent resources"]')?.getAttribute('aria-label');
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  native.calls = 0; native.pending = false; native.next = () => null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ResourceSummary />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

test('an agent process appears, is counted, and the summary drops when it exits', async () => {
  expect(label()).toBe('Agent resources, 0 MB memory, 0 processes, 0% CPU');
  native.next = () => sample(320, 2);
  await tick(5000);
  expect(label()).toBe('Agent resources, 320 MB memory, 2 processes, 1% CPU');
  native.next = () => sample(0, 0);
  await tick(5000);
  expect(label()).toBe('Agent resources, 0 MB memory, 0 processes, 1% CPU');
});

test('a failed or unsupported sample keeps the last good reading', async () => {
  native.next = () => sample(500, 1);
  await tick(5000);
  native.next = () => { throw new Error('ps failed'); };
  await tick(5000);
  expect(label()).toBe('Agent resources, 500 MB memory, 1 process, 1% CPU');
  native.next = () => null;
  await tick(5000);
  expect(label()).toBe('Agent resources, 500 MB memory, 1 process, 1% CPU');
});

test('a hidden window stops sampling and resumes when visible again', async () => {
  visibility = 'hidden';
  const before = native.calls;
  await tick(20_000);
  expect(native.calls).toBe(before);
  visibility = 'visible';
  await tick(5000);
  expect(native.calls).toBeGreaterThan(before);
});

test('a slow sample is never overlapped by another request', async () => {
  native.pending = true;
  await tick(5000);
  const stuck = native.calls;
  await tick(30_000);
  expect(native.calls).toBe(stuck);
});

test('unmounting stops all polling', async () => {
  await act(async () => root.unmount());
  const after = native.calls;
  await tick(30_000);
  expect(native.calls).toBe(after);
  root = createRoot(host);
});

test('the memory value turns amber at 3 GB and red at 6 GB without changing its text shape', async () => {
  native.next = () => sample(3 * 1024, 4);
  await tick(5000);
  expect(host.querySelector('[role="menuitem"] span:last-child')?.className).toContain('text-warning');
  native.next = () => sample(6 * 1024, 4);
  await tick(5000);
  expect(host.querySelector('[role="menuitem"] span:last-child')?.className).toContain('text-destructive');
});
