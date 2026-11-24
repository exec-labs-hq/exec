import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import { useCopyFeedback } from '../useCopyFeedback.js';

let root: Root;
let feedback: ReturnType<typeof useCopyFeedback>;
let mounted: boolean;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function Probe(): null {
  feedback = useCopyFeedback('The message');
  return null;
}

beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  mounted = true;
  await act(async () => root.render(<Probe />));
  vi.useFakeTimers();
});

afterEach(async () => {
  if (mounted) await act(async () => root.unmount());
  vi.useRealTimers();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

function clipboard(writeText?: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  });
}

test('a pending clipboard completion after unmount creates no feedback timer', async () => {
  let finish!: () => void;
  clipboard(() => new Promise<void>((resolve) => { finish = resolve; }));
  let pending!: Promise<void>;
  await act(async () => { pending = feedback.copy(); });
  await act(async () => root.unmount());
  mounted = false;
  await act(async () => { finish(); await pending; });
  expect(vi.getTimerCount()).toBe(0);
});

test('successful copy confirms the exact text, then feedback expires', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  clipboard(writeText);
  await act(async () => feedback.copy());
  expect(writeText).toHaveBeenCalledWith('The message');
  expect(feedback.copied).toBe(true);
  await act(async () => vi.advanceTimersByTime(2000));
  expect(feedback.copied).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('unmount clears feedback that has already started', async () => {
  clipboard(async () => undefined);
  await act(async () => feedback.copy());
  await act(async () => root.unmount());
  mounted = false;
  expect(vi.getTimerCount()).toBe(0);
});

test('clipboard failure and unavailable clipboard do not fake copied and dispatch error toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.uniqueID));
  clipboard(async () => { throw new Error('unavailable'); });
  await act(async () => feedback.copy());
  expect(feedback.copied).toBe(false);
  clipboard();
  await act(async () => feedback.copy());
  off();
  expect(feedback.copied).toBe(false);
  expect(toasts).toEqual(['clipboard:copy', 'clipboard:copy']);
  expect(vi.getTimerCount()).toBe(0);
});
