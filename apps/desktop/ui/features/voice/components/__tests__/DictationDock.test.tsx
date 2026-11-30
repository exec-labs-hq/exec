import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { DictationDock } from '../DictationDock.js';

let host: HTMLDivElement;
let root: Root;
const onAction = vi.fn();

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  onAction.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (pill: Parameters<typeof DictationDock>[0]['pill'], collapsed: boolean) => act(async () => {
  root.render(<DictationDock pill={pill} collapsed={collapsed} onAction={onAction} />);
});
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

test('expanded, it is the voice dock: status mark, status word and a quiet detail line', async () => {
  await render('listening', false);
  expect(host.querySelector('[data-testid="dictation-dock"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Dictating');
  expect(host.textContent).toContain('Release the key to paste');
  expect(host.querySelectorAll('button')).toHaveLength(0);
});

test('expanded, a missing text field says Copied and offers nothing to press', async () => {
  await render('no_field', false);
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Copied');
  expect(host.textContent).toContain('⌘V');
  expect(host.querySelectorAll('button')).toHaveLength(0);
});

test('expanded, a take being written can be cancelled', async () => {
  await render('transcribing', false);
  await act(async () => button('Cancel')?.click());
  expect(onAction).toHaveBeenCalledWith('dismiss');
});

test('expanded, a failed take offers Try again and Dismiss', async () => {
  await render('failed', false);
  await act(async () => button('Try again')?.click());
  await act(async () => button('Dismiss')?.click());
  expect(onAction.mock.calls).toEqual([['retry'], ['dismiss']]);
});

test('collapsed, the mark stands alone with its buttons stacked under it', async () => {
  await render('listening', true);
  expect(host.querySelector('[data-testid="dictation-dock-collapsed"]')).not.toBeNull();
  expect(host.querySelectorAll('button')).toHaveLength(0);
  await render('failed', true);
  await act(async () => button('Try again')?.click());
  expect(onAction).toHaveBeenCalledWith('retry');
});

test('expanded, expiring retry announces the new spoken recovery instruction and transfers focus from Try again to Dismiss', async () => {
  await render('failed', false);
  const statuses = () => [...host.querySelectorAll('[role="status"]')].map((node) => node.textContent);
  expect(statuses()[0]).toBe("Didn't work");
  expect(statuses()).toContain("Dictation didn't work. Try again, or dismiss it.");

  const retryBtn = button('Try again');
  expect(retryBtn).not.toBeNull();
  retryBtn!.focus();
  expect(document.activeElement).toBe(retryBtn);

  await render('failed_expired', false);
  expect(statuses()[0]).toBe("Didn't work");
  expect(statuses()).toContain("Dictation didn't work. Hold the dictation key to try again.");
  const dismissBtn = button('Dismiss');
  expect(dismissBtn).not.toBeNull();
  expect(document.activeElement).toBe(dismissBtn);
});
