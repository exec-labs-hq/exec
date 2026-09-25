import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { BrowserPasswordOffer } from '../../../../platform/tauri/browser-data.js';

const data = vi.hoisted(() => ({
  offerHandler: null as ((offer: BrowserPasswordOffer) => void) | null,
  forTab: vi.fn(),
  answer: vi.fn(),
  fill: vi.fn(),
}));
vi.mock('../../../../platform/tauri/browser-data.js', () => ({
  browserPasswordsForTab: data.forTab,
  browserPasswordAnswer: data.answer,
  browserPasswordFill: data.fill,
  onBrowserPasswordOffer: (_label: string, handler: (offer: BrowserPasswordOffer) => void) => {
    data.offerHandler = handler;
    return Promise.resolve(() => { data.offerHandler = null; });
  },
}));

import { PasswordButton } from '../components/PasswordButton.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  data.forTab.mockReset().mockResolvedValue([]);
  data.answer.mockReset().mockResolvedValue(undefined);
  data.fill.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(): Promise<void> {
  await act(async () => {
    root.render(<PasswordButton label="tab-1" url="https://a.com/home" onManage={vi.fn()} />);
  });
}

test('stays hidden until there is a sign-in to save, then asks and saves it', async () => {
  await render();
  expect(host.querySelector('button')).toBeNull();

  await act(async () => data.offerHandler!({ id: 'o1', origin: 'https://a.com', username: 'me', update: false }));
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Save password?');

  const save = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Save')!;
  await act(async () => save.click());

  expect(data.answer).toHaveBeenCalledWith('tab-1', 'o1', true);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test('fills a saved login for the site the tab is on', async () => {
  data.forTab.mockResolvedValue([{ id: 'l1', origin: 'https://a.com', username: 'me', lastUsedMs: 1 }]);
  await render();

  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Saved passwords"]')!.click());
  const row = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'me')!;
  await act(async () => row.click());

  expect(data.forTab).toHaveBeenCalledWith('tab-1');
  expect(data.fill).toHaveBeenCalledWith('tab-1', 'l1');
});
