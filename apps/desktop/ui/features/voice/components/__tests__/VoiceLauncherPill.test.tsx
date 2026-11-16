import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { VoiceLauncherPill } from '../VoiceLauncherPill.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const start = vi.fn<() => Promise<void>>();

beforeEach(() => {
  vi.useFakeTimers();
  start.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
});

const button = (): HTMLButtonElement => host.querySelector('button')!;
const mount = async (corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' = 'bottom-right'): Promise<void> => {
  await act(async () => { root.render(<VoiceLauncherPill corner={corner} onStart={start} />); });
};

test.each(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const)(
  'the corner tab follows the supplied native corner: %s', async (corner) => {
    await mount(corner);
    expect(host.querySelector('.voice-launcher')?.getAttribute('data-corner')).toBe(corner);
    expect(button().getAttribute('aria-label')).toBe('Start voice');
  },
);

test('hovering and decorative eye gestures never activate the microphone', async () => {
  await mount();
  await act(async () => {
    button().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(start).not.toHaveBeenCalled();
  expect(host.querySelector('[role=status]')?.textContent).toBe('Voice is off');
  expect(host.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
});

test('native dragging keeps the tab shape and shows a grab state without starting voice', async () => {
  await act(async () => { root.render(<VoiceLauncherPill corner="top-left" dragging onStart={start} />); });
  const tab = host.querySelector('.voice-launcher');
  expect(tab?.getAttribute('data-dragging')).toBe('true');
  expect(tab?.getAttribute('data-corner')).toBe('top-left');
  expect(button().classList.contains('cursor-grabbing')).toBe(true);
  expect(host.querySelector('[role=status]')?.textContent).toContain('Voice is off');
  await act(async () => { button().click(); });
  expect(start).not.toHaveBeenCalled();
  await act(async () => { root.render(<VoiceLauncherPill corner="top-left" onStart={start} />); });
  expect(host.querySelector('.voice-launcher')?.getAttribute('data-dragging')).toBe('false');
  expect(button().classList.contains('cursor-grab')).toBe(true);
});

test('repeated activation admits a single start while the first request is pending', async () => {
  await mount();
  await act(async () => { button().click(); button().click(); });
  expect(start).toHaveBeenCalledTimes(1);
  expect(button().disabled).toBe(true);
  expect(host.querySelector('[role=status]')?.textContent).toBe('Starting voice');
});

test('a failed start is announced and a deliberate retry is available', async () => {
  start.mockRejectedValueOnce(new Error('unavailable'));
  await mount();
  await act(async () => { button().click(); });
  expect(button().disabled).toBe(false);
  expect(host.querySelector('[role=status]')?.textContent).toBe("Couldn't start voice. Try again.");
  await act(async () => { button().click(); });
  expect(start).toHaveBeenCalledTimes(2);
});

test('an admission with no state response times out and remains retryable', async () => {
  await mount();
  await act(async () => { button().click(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
  expect(button().disabled).toBe(false);
  expect(host.querySelector('[role=status]')?.textContent).toBe("Couldn't start voice. Try again.");
  await act(async () => { button().click(); });
  expect(start).toHaveBeenCalledTimes(2);
});

test('an idle reset signal while starting immediately unlocks the tab for retry', async () => {
  const props = { corner: 'bottom-right' as const, onStart: start, resetSignal: 0 };
  await act(async () => { root.render(<VoiceLauncherPill {...props} />); });
  await act(async () => { button().click(); });
  expect(button().disabled).toBe(true);
  await act(async () => { root.render(<VoiceLauncherPill {...props} resetSignal={1} />); });
  expect(button().disabled).toBe(false);
  expect(host.querySelector('[role=status]')?.textContent).toBe("Couldn't start voice. Try again.");
  await act(async () => { button().click(); });
  expect(start).toHaveBeenCalledTimes(2);
});

test('the idle corner tab uses a dedicated light-invariant focus token instead of theme foreground', async () => {
  document.documentElement.dataset.theme = 'light';
  try {
    await mount();
    expect(button().className).toContain('focus-visible:outline-launcher-foreground');
    expect(button().className).not.toContain('focus-visible:outline-foreground');
  } finally {
    delete document.documentElement.dataset.theme;
  }
});
