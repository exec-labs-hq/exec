import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ErrorNotice, type ErrorNoticeProps } from '../ErrorNotice.js';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
async function render(props: Partial<ErrorNoticeProps> = {}) {
  await act(async () => root.render(<ErrorNotice title="Couldn't save the canvas" description="Try saving again." {...props} />));
}
const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label);

test('an opaque notice announces the message without inventing recovery actions', async () => {
  await render();
  expect(host.querySelector('[data-error-notice]')?.classList.contains('bg-floating-panel')).toBe(true);
  expect(host.querySelector('[data-error-notice]')?.classList.contains('fixed')).toBe(true);
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't save the canvasTry saving again.");
  expect(host.querySelector('button[title="Dismiss notification"]')).not.toBeNull();
});

test('inline placement keeps the notice in flow without auto-dismiss', async () => {
  await render({ placement: 'inline' });
  expect(host.querySelector('[data-error-notice]')?.classList.contains('fixed')).toBe(false);
  expect(host.querySelector('[data-error-notice]')?.classList.contains('bg-card')).toBe(true);
  expect(host.querySelector('button')).toBeNull();
});

test('a toast without actions auto-dismisses, pausing while hovered', async () => {
  vi.useFakeTimers();
  try {
    await render();
    expect(host.querySelector('[data-error-notice]')).not.toBeNull();
    const notice = host.querySelector<HTMLElement>('[data-error-notice]')!;
    await act(async () => {
      notice.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      notice.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    await act(async () => { vi.advanceTimersByTime(8000); });
    expect(host.querySelector('[data-error-notice]')).not.toBeNull();
    await act(async () => {
      notice.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
      notice.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    await act(async () => { vi.advanceTimersByTime(8000); });
    expect(host.querySelector('[data-error-notice]')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('dismissal remains controlled, restores focus and uses a native anchored hint', async () => {
  const dismiss = vi.fn();
  const origin = document.createElement('button'); document.body.prepend(origin); origin.focus();
  await render({ onDismiss: dismiss });
  const close = host.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]')!;
  expect(close.getAttribute('aria-label')).toBe("Dismiss Couldn't save the canvas");
  await act(async () => { close.focus(); close.click(); });
  expect(dismiss).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(origin);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  await render({ title: 'A different action failed', onDismiss: dismiss });
  expect(host.textContent).toContain('A different action failed');
  origin.remove();
});

test('pointer dismissal restores outside focus without relying on the legacy global event', async () => {
  vi.stubGlobal('event', undefined);
  const origin = document.createElement('input');
  document.body.prepend(origin);
  try {
    origin.focus();
    await render({ onDismiss: vi.fn() });
    const close = host.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]')!;
    await act(async () => close.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    // WebKit does not always focus a button after a pointer action.
    origin.blur();
    await act(async () => close.click());
    expect(document.activeElement).toBe(origin);
  } finally {
    vi.unstubAllGlobals();
    origin.remove();
  }
});

test('failed asynchronous recovery is caught, explained, and clears with the next error', async () => {
  const retry = vi.fn().mockRejectedValue(new Error('raw implementation detail'));
  await render({ action: { label: 'Try again', onClick: retry, failureMessage: "The canvas wasn't saved. Try again." } });
  await act(async () => button('Try again')!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("The canvas wasn't saved. Try again.");
  expect(host.textContent).not.toContain('raw implementation detail');
  await render({ title: 'Another failure' });
  expect(host.textContent).not.toContain("The canvas wasn't saved.");
});

test('a pending action prevents both duplicate retries and a conflicting secondary action', async () => {
  let complete!: () => void;
  const primary = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
  const secondary = vi.fn();
  await render({ action: { label: 'Restart Exec', onClick: primary }, secondaryAction: { label: 'Quit Exec', onClick: secondary } });
  await act(async () => { button('Restart Exec')!.click(); button('Restart Exec')!.click(); button('Quit Exec')!.click(); });
  expect(primary).toHaveBeenCalledOnce(); expect(secondary).not.toHaveBeenCalled();
  expect(button('Restart Exec')?.getAttribute('aria-busy')).toBe('true');
  expect(button('Restart Exec')?.disabled).toBe(true);
  expect(button('Restart Exec')?.querySelector('[aria-hidden="true"].animate-spin')).not.toBeNull();
  await act(async () => complete());
  expect(button('Restart Exec')?.getAttribute('aria-busy')).toBe('false');
  expect(button('Restart Exec')?.disabled).toBe(false);
  await act(async () => button('Quit Exec')!.click());
  expect(secondary).toHaveBeenCalledOnce();
});

test('a previous asynchronous action cannot attach its error to a replacement notice', async () => {
  let reject!: (reason: unknown) => void;
  await render({ action: { label: 'Try again', onClick: () => new Promise<void>((_, fail) => { reject = fail; }),
    failureMessage: 'Previous operation failed.' } });
  await act(async () => button('Try again')!.click());
  await render({ title: 'New operation failed' });
  await act(async () => reject(new Error('old failure')));
  expect(host.textContent).toContain('New operation failed');
  expect(host.textContent).not.toContain('Previous operation failed.');
});

test('a recovery rejected after dismissal cannot affect a newly mounted notification', async () => {
  let reject!: (reason: unknown) => void;
  await render({ action: { label: 'Try again', onClick: () => new Promise<void>((_, fail) => { reject = fail; }),
    failureMessage: 'Dismissed operation failed.' } });
  await act(async () => button('Try again')!.click());
  await act(async () => root.render(null));
  await render({ title: 'Current failure' });
  await act(async () => reject(new Error('late rejection')));
  expect(host.textContent).toContain('Current failure');
  expect(host.textContent).not.toContain('Dismissed operation failed.');
});

test('identical copy with a different retry target admits the new action and fences old completion', async () => {
  let rejectOld!: (reason: unknown) => void;
  let completeNew!: () => void;
  const oldRetry = vi.fn(() => new Promise<void>((_, reject) => { rejectOld = reject; }));
  const newRetry = vi.fn(() => new Promise<void>(resolve => { completeNew = resolve; }));
  const secondary = vi.fn();
  const secondaryAction = { label: 'Open Settings', onClick: secondary };
  await render({ action: { label: 'Try again', onClick: oldRetry, failureMessage: 'Old target failed.' }, secondaryAction });
  await act(async () => button('Try again')!.click());
  await render({ action: { label: 'Try again', onClick: newRetry }, secondaryAction });
  expect(button('Try again')).toBeDefined();
  await act(async () => button('Try again')!.click());
  expect(newRetry).toHaveBeenCalledOnce();
  await act(async () => rejectOld(new Error('old rejection')));
  expect(host.textContent).not.toContain('Old target failed.');
  await act(async () => button('Open Settings')!.click());
  expect(secondary).not.toHaveBeenCalled();
  await act(async () => completeNew());
  await act(async () => button('Open Settings')!.click());
  expect(secondary).toHaveBeenCalledOnce();
});
