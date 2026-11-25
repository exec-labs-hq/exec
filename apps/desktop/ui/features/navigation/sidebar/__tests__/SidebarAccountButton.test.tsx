import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { ClerkAccountUiContext } from '../../../../platform/clerk/clerk-account-ui.js';
import type { SidebarShortcuts } from '../model.js';
import { SidebarAccountButton } from '../SidebarAccountButton.js';
import { SidebarCollapsedAccount } from '../SidebarCollapsedAccount.js';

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
  document.body.querySelectorAll('[role="menu"], [role="dialog"]').forEach((node) => node.remove());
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
  expect(document.body.querySelector('[role="menu"]')).not.toBeNull();

  const accountSettingsItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((item) => item.textContent?.includes('Account settings'));
  expect(accountSettingsItem).toBeDefined();

  await act(async () => accountSettingsItem?.click());
  expect(document.body.querySelector('[role="menu"]')).toBeNull();
  expect(trigger?.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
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
  const item = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((el) => el.textContent?.includes('Account settings'));
  await act(async () => item?.click());
  off();
  expect(toasts).toContain("Couldn't open account settings. Try again.");
});

function shortcuts(overrides: Partial<SidebarShortcuts> = {}): SidebarShortcuts {
  return {
    inboxActive: false,
    onOpenInbox: vi.fn(),
    onOpenUsage: vi.fn(),
    themeMode: 'dark',
    onToggleTheme: vi.fn(),
    keepAwake: { supported: true, mode: 'auto', onChange: vi.fn() },
    ...overrides,
  };
}

const item = (role: string, label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>(`[role="${role}"]`)].find((el) => el.textContent?.includes(label));

async function openMenu(value: SidebarShortcuts): Promise<void> {
  await act(async () => root.render(<SidebarAccountButton onOpenSettings={vi.fn()} shortcuts={value} />));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click());
}

test('Usage opens its page and closes the menu', async () => {
  const value = shortcuts();
  await openMenu(value);
  await act(async () => item('menuitem', 'Usage')?.click());
  expect(value.onOpenUsage).toHaveBeenCalledOnce();
  expect(document.body.querySelector('[role="menu"]')).toBeNull();
});

test('the dark mode switch changes the theme and leaves the menu open', async () => {
  const value = shortcuts();
  await openMenu(value);
  const theme = item('menuitemcheckbox', 'Dark mode');
  expect(theme?.getAttribute('aria-checked')).toBe('true');
  await act(async () => theme?.click());
  expect(value.onToggleTheme).toHaveBeenCalledOnce();
  expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
});

test('keep awake advances to the next mode and leaves the menu open', async () => {
  const value = shortcuts();
  await openMenu(value);
  expect(item('menuitem', 'Keep awake')?.textContent).toContain('Agent');
  await act(async () => item('menuitem', 'Keep awake')?.click());
  expect(value.keepAwake.onChange).toHaveBeenCalledWith('off');
  expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
});

test('keyboard moves through every row with wrap, Escape restores trigger focus, and Enter runs the focused row', async () => {
  const value = shortcuts();
  await openMenu(value);
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="account-menu-trigger"]')!;
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!;
  const press = (key: string) => act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
  await press('End');
  expect(document.activeElement?.textContent).toContain('Agent memory');
  await press('ArrowDown');
  expect(document.activeElement?.textContent).toContain('Analytical Engine');
  await press('ArrowUp');
  expect(document.activeElement?.textContent).toContain('Agent memory');
  await press('ArrowUp');
  expect(document.activeElement?.textContent).toContain('Account settings');
  await press('ArrowUp');
  await press('ArrowUp');
  expect(document.activeElement?.textContent).toContain('Dark mode');
  await press('Enter');
  expect(value.onToggleTheme).toHaveBeenCalledOnce();
  await press('Escape');
  expect(document.body.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('clicking inside a toast does not dismiss the open account menu', async () => {
  await openMenu(shortcuts());
  const toastRegion = document.createElement('div');
  toastRegion.setAttribute('role', 'region');
  toastRegion.setAttribute('aria-label', 'Notifications');
  const toastButton = document.createElement('button');
  toastRegion.append(toastButton);
  document.body.append(toastRegion);
  try {
    await act(async () => {
      toastButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
  } finally {
    toastRegion.remove();
  }
});

test('collapsed 52px avatar opens the Account PopoverMenu in 1 click without expanding the sidebar', async () => {
  const onOpenSettings = vi.fn();
  await act(async () =>
    root.render(<SidebarCollapsedAccount onOpenSettings={onOpenSettings} shortcuts={shortcuts()} />),
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Account and settings"][data-testid="account-menu-trigger"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.click());
  const menu = document.body.querySelector<HTMLElement>('[role="menu"][aria-label="Account and workspace"]');
  expect(menu).not.toBeNull();
  await act(async () => item('menuitem', 'Settings')?.click());
  expect(onOpenSettings).toHaveBeenCalledOnce();
});

test('the menu reports agent memory as a menuitem only when app shortcuts are present', async () => {
  await openMenu(shortcuts());
  expect(document.body.querySelector('[role="menuitem"][aria-label^="Agent resources"]')).not.toBeNull();
  await act(async () => root.render(<SidebarAccountButton onOpenSettings={vi.fn()} />));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click());
  expect(document.body.querySelector('[role="menuitem"][aria-label^="Agent resources"]')).toBeNull();
});
