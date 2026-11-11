import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useOptimisticValue } from '../useOptimisticValue.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let set: (next: string) => void = () => undefined;
let seen = '';
function Probe({ value }: { value: string }): null {
  const [shown, choose] = useOptimisticValue(value, 1_000);
  seen = shown;
  set = choose;
  return null;
}
let root: ReturnType<typeof createRoot>;
const render = async (value: string): Promise<void> => { await act(async () => { root.render(<Probe value={value} />); }); };
beforeEach(() => { vi.useFakeTimers(); root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => { root.unmount(); }); vi.useRealTimers(); });

test('a pick shows at once, before the Console has answered', async () => {
  await render('low');
  await act(async () => { set('high'); });
  expect(seen).toBe('high');
});

test('a late answer to an earlier pick does not pull the control backwards during a drag', async () => {
  await render('low');
  await act(async () => { set('medium'); });
  await act(async () => { set('high'); });
  await render('medium');
  expect(seen).toBe('high');
  await render('high');
  expect(seen).toBe('high');
});

test('a change made elsewhere is followed once nothing of ours is waiting', async () => {
  await render('low');
  await act(async () => { set('high'); });
  await render('high');
  await render('medium');
  expect(seen).toBe('medium');
});

test('a pick the Console never confirms gives way to what it says, so the control cannot lie for long', async () => {
  await render('low');
  await act(async () => { set('high'); });
  expect(seen).toBe('high');
  await act(async () => { vi.advanceTimersByTime(1_001); });
  expect(seen).toBe('low');
});
