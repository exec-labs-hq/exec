import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import { LoopRunDetails } from '../components/LoopRunDetails.js';

test('run details retain custom chevron disclosure, keyboard focus, and Show/Hide details state', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const staticHost = document.createElement('div');
  staticHost.innerHTML = renderToStaticMarkup(<LoopRunDetails detail="Completed three steps." />);
  const summary = staticHost.querySelector('summary')!;
  expect(summary.textContent).toBe('Show details');
  expect(summary.querySelector('svg')).not.toBeNull();
  expect(summary.classList.contains('interactive-surface')).toBe(false);
  expect(summary.classList.contains('focus-visible:ring-2')).toBe(true);
  expect(staticHost.querySelector('pre')?.textContent).toBe('Completed three steps.');
  expect(staticHost.querySelector('button')).not.toBeNull();

  const liveHost = document.createElement('div');
  document.body.append(liveHost);
  const root = createRoot(liveHost);
  await act(async () => root.render(<LoopRunDetails detail="Completed three steps." />));
  const details = liveHost.querySelector('details')!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  expect(liveHost.querySelector('summary')?.textContent).toBe('Hide details');
  await act(async () => root.unmount());
  liveHost.remove();
});

afterEach(() => vi.useRealTimers());

test('copy feedback fades after two seconds, points at the text below, and resets for new details', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<LoopRunDetails detail="first" />));
  const copy = () => act(async () => { host.querySelector('button')!.click(); });
  await copy();
  expect(host.textContent).toContain('Details copied.');
  await act(async () => { vi.advanceTimersByTime(2000); });
  expect(host.textContent).not.toContain('Details copied.');

  await copy();
  expect(host.textContent).toContain('Select and copy the text below.');

  const details = host.querySelector('details')!;
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')); });
  expect(host.querySelector('summary')?.textContent).toBe('Hide details');
  await act(async () => root.render(<LoopRunDetails detail="second" />));
  expect(host.querySelector('summary')?.textContent).toBe('Show details');
  expect(host.querySelector('details')?.open).toBe(false);
  expect(host.textContent).not.toContain('Select and copy');
  await act(async () => root.unmount());
  host.remove();
});
