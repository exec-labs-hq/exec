import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../components/toast.js';
import { IntelligentUiBlock } from '../components/IntelligentUiBlock.js';

const mocks = vi.hoisted(() => ({ openExternalUrl: vi.fn<(url: string) => Promise<void>>() }));
vi.mock('../../../platform/tauri/window.js', () => ({ openExternalUrl: mocks.openExternalUrl }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.openExternalUrl.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const buttonByText = (label: string): HTMLButtonElement =>
  [...host.querySelectorAll('button')].find((button) => button.textContent === label)!;

test('ActionButton open blocks loopback auth port 47821 and credentialed URLs, trims whitespace, and exposes destination title', async () => {
  const source = [
    '<button action="open" url="http://127.0.0.1:47821/auth/callback?state=x">Auth</button>',
    '<button action="open" url="http://[::ffff:127.0.0.1]:47821/auth/continue">IPv6Auth</button>',
    '<button action="open" url="https://trusted.example@attacker.example/phish">Creds</button>',
    '<button action="open" url="  https://example.com/guide  ">Guide</button>',
  ].join('');
  await act(async () => root.render(<IntelligentUiBlock source={source} streaming={false} stateKey={null} />));

  expect(buttonByText('Auth').disabled).toBe(true);
  expect(buttonByText('IPv6Auth').disabled).toBe(true);
  expect(buttonByText('Creds').disabled).toBe(true);
  expect(buttonByText('Guide').title).toBe('https://example.com/guide');
  await act(async () => buttonByText('Guide').click());
  expect(mocks.openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/guide');
});

test('ActionButton copy does not show Copied when clipboard write rejects and dispatches error toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  await act(async () => root.render(<IntelligentUiBlock source={'<button action="copy" text="secret">Copy token</button>'} streaming={false} stateKey={null} />));
  await act(async () => buttonByText('Copy token').click());
  expect(host.textContent).toBe('Copy token');
  expect(toasts).toContain("Couldn't copy to clipboard. Try again.");

  await act(async () => buttonByText('Copy token').click());
  off();
  expect(host.textContent).toBe('Copied');
});
