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
const button = (label: string) => [...document.body.querySelectorAll('button')].find(item => item.textContent === label);

test('projects error into toast layer without rendering inline DOM in caller host', async () => {
  await render();
  expect(host.innerHTML).toBe('');
  expect(document.body.querySelector('[data-exec-toast]')).not.toBeNull();
  expect(document.body.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't save the canvasTry saving again.");
  const close = document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]');
  expect(close).not.toBeNull();
  expect(close?.getAttribute('aria-label')).toBe("Dismiss Couldn't save the canvas");
  const standalone = document.body.querySelector('[data-exec-standalone-toast]');
  expect(standalone?.className).toContain('right-3');
  expect(standalone?.className).toContain('top-11');
  await act(async () => close!.click());
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
});

test('persistent notice without onDismiss omits dismiss control', async () => {
  await render({ title: 'Settings need attention', persistent: true });
  expect(document.body.querySelector('button[title="Dismiss notification"]')).toBeNull();
});

test('dismissal remains controlled, restores focus and uses a native anchored hint', async () => {
  const dismiss = vi.fn();
  const origin = document.createElement('button'); document.body.prepend(origin); origin.focus();
  await render({ onDismiss: dismiss });
  const close = document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]')!;
  expect(close.getAttribute('aria-label')).toBe("Dismiss Couldn't save the canvas");
  await act(async () => { close.focus(); close.click(); });
  expect(dismiss).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(origin);
  expect(document.body.querySelector('[role="alert"]')).not.toBeNull();
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  await render({ title: 'A different action failed', onDismiss: dismiss });
  expect(document.body.textContent).toContain('A different action failed');
  origin.remove();
});

test('pointer dismissal restores outside focus without relying on the legacy global event', async () => {
  vi.stubGlobal('event', undefined);
  const origin = document.createElement('input');
  document.body.prepend(origin);
  try {
    origin.focus();
    await render({ onDismiss: vi.fn() });
    const close = document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]')!;
    await act(async () => close.dispatchEvent(new Event('pointerdown', { bubbles: true })));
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
  expect(document.body.textContent).toContain("The canvas wasn't saved. Try again.");
  expect(document.body.textContent).not.toContain('raw implementation detail');
  await render({ title: 'Another failure' });
  expect(document.body.textContent).not.toContain("The canvas wasn't saved.");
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
  expect(document.body.textContent).toContain('New operation failed');
  expect(document.body.textContent).not.toContain('Previous operation failed.');
});

test('a recovery rejected after dismissal cannot affect a newly mounted notification', async () => {
  let reject!: (reason: unknown) => void;
  await render({ action: { label: 'Try again', onClick: () => new Promise<void>((_, fail) => { reject = fail; }),
    failureMessage: 'Dismissed operation failed.' } });
  await act(async () => button('Try again')!.click());
  await act(async () => root.render(null));
  await render({ title: 'Current failure' });
  await act(async () => reject(new Error('late rejection')));
  expect(document.body.textContent).toContain('Current failure');
  expect(document.body.textContent).not.toContain('Dismissed operation failed.');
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
  expect(document.body.textContent).not.toContain('Old target failed.');
  await act(async () => button('Open Settings')!.click());
  expect(secondary).not.toHaveBeenCalled();
  await act(async () => completeNew());
  await act(async () => button('Open Settings')!.click());
  expect(secondary).toHaveBeenCalledOnce();
});
