import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { UsageDataRow } from '../UsageDataRow.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));
vi.mock('../../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));
// Errors are toasts in the app; the stub renders the description so the test can read it.
vi.mock('../../../../components/ErrorNotice.js', () => ({
  ErrorNotice: ({ description }: { description?: string }) => <p role="alert">{description}</p>,
}));

let host: HTMLDivElement;
let root: Root;

const toggle = (): HTMLElement => {
  const control = host.querySelector<HTMLElement>('[role="switch"], input[type="checkbox"]');
  if (!control) throw new Error('The usage data switch is missing.');
  return control;
};

function isSwitchChecked(control: HTMLElement): boolean {
  const aria = control.getAttribute('aria-checked');
  if (aria !== null) return aria === 'true';
  return control instanceof HTMLInputElement && control.checked;
}

function isSwitchDisabled(control: HTMLElement): boolean {
  if (control.getAttribute('aria-disabled') === 'true') return true;
  return (control instanceof HTMLInputElement || control instanceof HTMLButtonElement) && control.disabled;
}

async function render(): Promise<void> {
  await act(async () => root.render(<UsageDataRow />));
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('shows the current choice and says what is and is not collected', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ enabled: true, lockedByEnvironment: false });
  await render();
  expect(mocks.invokeFinite).toHaveBeenCalledWith('metrics_enabled');
  expect(host.textContent).toContain('Share usage data');
  expect(host.textContent).toContain('Never your conversations, files, or prompts.');
  expect(isSwitchChecked(toggle())).toBe(true);
});

test('turning it off and back on asks the app to update and shows what the app answered', async () => {
  mocks.invokeFinite
    .mockResolvedValueOnce({ enabled: true, lockedByEnvironment: false })
    .mockResolvedValueOnce({ enabled: false, lockedByEnvironment: false })
    .mockResolvedValueOnce({ enabled: true, lockedByEnvironment: false });
  await render();
  await act(async () => toggle().click());
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('set_metrics_enabled', { enabled: false });
  expect(isSwitchChecked(toggle())).toBe(false);
  await act(async () => toggle().click());
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('set_metrics_enabled', { enabled: true });
  expect(isSwitchChecked(toggle())).toBe(true);
});

test('an environment lock disables the switch as off, explains why, and never calls set_metrics_enabled', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ enabled: false, lockedByEnvironment: true });
  await render();
  expect(host.textContent).toContain('Turned off by your environment settings.');
  expect(isSwitchChecked(toggle())).toBe(false);
  expect(isSwitchDisabled(toggle())).toBe(true);
  await act(async () => toggle().click());
  expect(mocks.invokeFinite).toHaveBeenCalledTimes(1);
});

test('a failed opt-out write keeps the switch on and offers the person a plain message', async () => {
  mocks.invokeFinite
    .mockResolvedValueOnce({ enabled: true, lockedByEnvironment: false })
    .mockRejectedValueOnce(new Error('disk full'));
  await render();
  await act(async () => toggle().click());
  expect(mocks.invokeFinite).toHaveBeenLastCalledWith('set_metrics_enabled', { enabled: false });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not save the usage data setting. Try again.');
  expect(host.textContent).not.toContain('disk full');
  expect(isSwitchChecked(toggle())).toBe(true);
});

test('a failed read offers a retry instead of a switch that lies', async () => {
  mocks.invokeFinite
    .mockRejectedValueOnce(new Error('boom'))
    .mockResolvedValueOnce({ enabled: true, lockedByEnvironment: false });
  await render();
  expect(host.querySelector('[role="switch"], input[type="checkbox"]')).toBeNull();
  const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
  expect(retry).toBeTruthy();
  await act(async () => retry?.click());
  expect(toggle()).toBeTruthy();
});
