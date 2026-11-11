import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useLingering } from '../useLingering.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let seen: { value: string | null; leaving: boolean };
function Probe({ value }: { value: string | null }): null {
  seen = useLingering(value, 100);
  return null;
}
const render = async (value: string | null): Promise<void> => { await act(async () => { root.render(<Probe value={value} />); }); };
beforeEach(() => { vi.useFakeTimers(); root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => { root.unmount(); }); vi.useRealTimers(); });

test('a value that goes away stays for the time given, marked as leaving, then is gone', async () => {
  await render('call');
  expect(seen).toEqual({ value: 'call', leaving: false });
  await render(null);
  expect(seen).toEqual({ value: 'call', leaving: true });
  await act(async () => { vi.advanceTimersByTime(99); });
  expect(seen).toEqual({ value: 'call', leaving: true });
  await act(async () => { vi.advanceTimersByTime(1); });
  expect(seen).toEqual({ value: null, leaving: false });
});

test('a value that comes back while it is leaving is current again and does not disappear later', async () => {
  await render('one');
  await render(null);
  await act(async () => { vi.advanceTimersByTime(50); });
  await render('two');
  expect(seen).toEqual({ value: 'two', leaving: false });
  await act(async () => { vi.advanceTimersByTime(500); });
  expect(seen).toEqual({ value: 'two', leaving: false });
});

test('nothing ever shown never lingers', async () => {
  await render(null);
  expect(seen).toEqual({ value: null, leaving: false });
});
