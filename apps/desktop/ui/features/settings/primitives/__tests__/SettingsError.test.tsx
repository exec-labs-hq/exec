import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SettingsError } from '../components/SettingsRows.js';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('settings errors project into a toast without rendering inline DOM', async () => {
  await act(async () => root.render(<SettingsError message="Couldn't save this preference. Try again." />));
  expect(host.innerHTML).toBe('');
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't save this preference. Try again.");
  expect(document.body.querySelector('[data-exec-toast]')).not.toBeNull();
  expect(document.body.querySelector('button')).toBeNull();
});

test('settings callers can provide a scoped retry in the toast without changing preference behavior', async () => {
  const retry = vi.fn();
  await act(async () => root.render(<SettingsError message="Couldn't save this preference." action={{ label: 'Try again', onClick: retry }} />));
  await act(async () => document.body.querySelector<HTMLButtonElement>('button')!.click());
  expect(retry).toHaveBeenCalledOnce();
});
