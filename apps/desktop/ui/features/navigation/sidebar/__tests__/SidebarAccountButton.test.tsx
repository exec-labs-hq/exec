import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { ClerkAccountUiContext } from '../../../../platform/clerk/clerk-account-ui.js';
import { SidebarAccountButton } from '../SidebarAccountButton.js';

const mocks = vi.hoisted(() => ({
  activate: vi.fn(async () => undefined),
}));

vi.mock('@clerk/react', () => ({
  useClerk: () => ({ openUserProfile: vi.fn() }),
  useUser: () => ({
    user: {
      id: 'user_1',
      fullName: 'Ada Lovelace',
      primaryEmailAddress: { emailAddress: 'ada@example.com' },
      imageUrl: '',
    },
  }),
}));

vi.mock('../../../../organization/OrganizationProvider.js', () => ({
  useOrganization: () => ({
    active: { id: 'org_1', name: 'Analytical Engine', current_role: 'org:admin' },
    memberships: [{ id: 'org_1', name: 'Analytical Engine', current_role: 'org:admin' }],
    activate: mocks.activate,
  }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('Account settings closes the menu and invokes openUserProfile', async () => {
  const openUserProfile = vi.fn(async () => undefined);
  await act(async () =>
    root.render(
      <ClerkAccountUiContext.Provider value={{ opening: false, openUserProfile }}>
        <SidebarAccountButton onOpenSettings={vi.fn()} />
      </ClerkAccountUiContext.Provider>,
    ),
  );

  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  expect(trigger).not.toBeNull();
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');

  await act(async () => trigger?.click());
  expect(trigger?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[role="menu"]')).not.toBeNull();

  const accountSettingsItem = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((item) => item.textContent?.includes('Account settings'));
  expect(accountSettingsItem).toBeDefined();

  await act(async () => accountSettingsItem?.click());
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(openUserProfile).toHaveBeenCalledOnce();
});

test('Account settings shows an error toast if openUserProfile rejects', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  const openUserProfile = vi.fn(async () => {
    throw new Error('Clerk UI script load failed');
  });
  await act(async () =>
    root.render(
      <ClerkAccountUiContext.Provider value={{ opening: false, openUserProfile }}>
        <SidebarAccountButton onOpenSettings={vi.fn()} />
      </ClerkAccountUiContext.Provider>,
    ),
  );

  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click());
  const item = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((el) => el.textContent?.includes('Account settings'));
  await act(async () => item?.click());
  off();
  expect(toasts).toContain("Couldn't open account settings. Try again.");
});
