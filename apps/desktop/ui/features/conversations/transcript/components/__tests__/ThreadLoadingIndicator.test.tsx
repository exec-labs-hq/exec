import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ThreadLoadingIndicator } from '../ThreadLoadingIndicator.js';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
let host: HTMLDivElement;
let root: Root;

function mount(startedAt: number | null): void {
  root = createRoot(host);
  act(() => root.render(<ThreadLoadingIndicator startedAt={startedAt} />));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

test('counts from the turn start, not from when the view mounted', () => {
  mount(NOW - 95_000);
  expect(host.textContent).toContain('1m 35s');
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(host.textContent).toContain('1m 36s');
});

test('keeps counting across a tab switch that unmounts the view', () => {
  mount(NOW - 30_000);
  act(() => root.unmount());
  vi.setSystemTime(NOW + 12_000);
  mount(NOW - 30_000);
  expect(host.textContent).toContain('42s');
});

test('falls back to counting from mount while the turn start is unknown', () => {
  mount(null);
  expect(host.textContent).toContain('0s');
  act(() => { vi.advanceTimersByTime(3_000); });
  expect(host.textContent).toContain('3s');
});
