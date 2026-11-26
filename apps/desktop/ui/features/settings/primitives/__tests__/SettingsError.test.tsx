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
  const dismiss = document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]');
  expect(dismiss).not.toBeNull();
  expect(dismiss?.getAttribute('aria-label')).toBe('Dismiss Settings need attention');
  await act(async () => dismiss!.click());
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
});

test('settings callers can provide a scoped retry in the toast without changing preference behavior', async () => {
  const retry = vi.fn();
  await act(async () => root.render(<SettingsError message="Couldn't save this preference." action={{ label: 'Try again', onClick: retry }} />));
  const retryBtn = [...document.body.querySelectorAll('button')].find((btn) => btn.textContent === 'Try again')!;
  await act(async () => retryBtn.click());
  expect(retry).toHaveBeenCalledOnce();
});
