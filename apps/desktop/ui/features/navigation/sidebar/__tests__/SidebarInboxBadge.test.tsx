import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const inbox = vi.hoisted(() => ({ unread: 0 }));
vi.mock('../../../notifications/public.js', () => ({
  useNotifications: () => ({ summary: { unread: inbox.unread } }),
  badgeLabel: (unread: number) => (unread <= 0 ? null : unread > 9 ? '9+' : String(unread)),
}));

import { SidebarPrimaryActions } from '../SidebarPrimaryActions.js';

let host: HTMLDivElement;
let root: Root;
const show = (collapsed: boolean) =>
  act(async () =>
    root.render(
      <SidebarPrimaryActions
        activePage=""
        attentionCount={0}
        collapsed={collapsed}
        onNavigate={vi.fn()}
        onOpenInbox={vi.fn()}
        onOpenSearch={vi.fn()}
        searchOpen={false}
      />,
    ),
  );

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('the Inbox row keeps a clean accessible name with no unread description when everything is read', async () => {
  inbox.unread = 0;
  await show(false);
  const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.includes('Inbox'))!;
  expect(button.getAttribute('aria-describedby')).toBeNull();
  expect(host.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe('');
});

test('the Inbox row keeps its accessible name stable and exposes the exact unread count via aria-describedby', async () => {
  inbox.unread = 12;
  await show(false);
  const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.includes('Inbox'))!;
  const pill = button.querySelector<HTMLElement>('span[aria-hidden="true"]');
  expect(pill?.textContent).toBe('9+');
  const descId = button.getAttribute('aria-describedby');
  expect(descId).toBeTruthy();
  const status = host.querySelector<HTMLElement>(`#${CSS.escape(descId!)}`);
  expect(status?.getAttribute('role')).toBe('status');
  expect(status?.getAttribute('aria-live')).toBe('polite');
  expect(status?.textContent).toBe('12 unread');
});

test('the collapsed Inbox keeps an attention dot and aria-describedby while anything is unread', async () => {
  inbox.unread = 3;
  await show(true);
  const collapsed = host.querySelector<HTMLButtonElement>('button[aria-label="Inbox"]')!;
  expect(collapsed.querySelector('span[aria-hidden="true"]')).not.toBeNull();
  const statusEl = host.querySelector<HTMLElement>('[role="status"][aria-live="polite"]')!;
  expect(statusEl.id).toBeTruthy();
  expect(statusEl.textContent).toBe('3 unread');
  expect(collapsed.getAttribute('aria-describedby')?.split(/\s+/)).toContain(statusEl.id);

  inbox.unread = 0;
  await show(true);
  const cleared = host.querySelector<HTMLButtonElement>('button[aria-label="Inbox"]')!;
  expect(cleared.querySelector('span[aria-hidden="true"]')).toBeNull();
  expect(cleared.getAttribute('aria-describedby')?.split(/\s+/) ?? []).not.toContain(statusEl.id);
});
