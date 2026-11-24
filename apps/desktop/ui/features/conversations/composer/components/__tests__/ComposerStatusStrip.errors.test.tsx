import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ComposerStatusStrip } from '../ComposerStatusStrip.js';
let host: HTMLDivElement;
let root: Root;
const dismiss = vi.fn();
const retry = vi.fn().mockResolvedValue(undefined);
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
async function render(text = 'Original message', message = 'Try sending again.') {
  await act(async () => root.render(<ComposerStatusStrip layout="docked" armedSwitch={null} pendingSwitch={null}
    onConfirmSwitch={vi.fn()} onKeepThisChat={vi.fn()}
    onDismissError={dismiss} onRetry={retry} sendError={{ text, message }} />));
}
const toastRoot = () => document.body.querySelector<HTMLElement>('[data-exec-standalone-toast]');
const button = (label: string) => [...(toastRoot()?.querySelectorAll('button') ?? [])].find(item => item.textContent === label);

test('message recovery projects a toast with zero inline DOM and retries the failed text only on request', async () => {
  await render();
  expect(host.innerHTML).toBe('');
  expect(toastRoot()?.querySelector('[data-exec-toast]')).not.toBeNull();
  expect(retry).not.toHaveBeenCalled();
  await act(async () => button('Try again')!.click());
  expect(retry).toHaveBeenCalledWith('Original message');
});
test('empty message errors have dismissal without offering an impossible resend', async () => {
  await render('   ');
  expect(button('Try again')).toBeUndefined();
  await act(async () => toastRoot()!.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]')!.click());
  expect(dismiss).toHaveBeenCalledOnce();
  await render('Next message', 'Another message could not be sent.');
  expect(toastRoot()?.querySelector('[role="alert"]')?.textContent).toContain('Another message could not be sent.');
});
test('failed resend stays actionable without exposing implementation details', async () => {
  retry.mockRejectedValueOnce(new Error('internal detail'));
  await render();
  await act(async () => button('Try again')!.click());
  expect(toastRoot()?.textContent).toContain("Your message wasn't sent. Try again when you're ready.");
  expect(toastRoot()?.textContent).not.toContain('internal detail');
  expect(button('Try again')).toBeDefined();
});
