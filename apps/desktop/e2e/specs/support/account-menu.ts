import type { Locator, Page } from '@playwright/test';

/** Opens the account menu in the sidebar footer, or returns it as it already is. */
export async function openAccountMenu(page: Page): Promise<Locator> {
  // Named by the workspace and person it shows, so it is found by a stable id rather than by a fixture's name.
  const trigger = page.getByTestId('account-menu-trigger');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  return page.getByRole('menu', { name: 'Account and workspace', exact: true });
}

/** Chooses one row of the account menu, such as Settings, Usage or Dark mode. */
export async function chooseAccountItem(
  page: Page,
  name: string,
  role: 'menuitem' | 'menuitemcheckbox' = 'menuitem',
): Promise<void> {
  const menu = await openAccountMenu(page);
  await menu.getByRole(role, { name, exact: true }).click();
}

export const openSettings = (page: Page): Promise<void> => chooseAccountItem(page, 'Settings');
